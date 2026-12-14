import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, transaction } from "@/db";
import { newId } from "@/lib/ids";
import { postJournal, trialBalance, reverseJournal } from "@/server/ledger";
import { cancelInvoice, getInvoice } from "@/server/invoices";
import { bootstrap, createTestCustomer, createTestInvoice, type Bootstrap } from "./helpers";

let ctx: Bootstrap;

beforeEach(async () => {
  ctx = await bootstrap("owner");
});
afterAll(async () => {
  await closeDb();
});

async function accountId(code: string): Promise<string> {
  const row = await ctx.db
    .prepare("SELECT id FROM accounts WHERE org_id = ? AND code = ?")
    .get<{ id: string }>(ctx.organization.id, code);
  return row!.id;
}

describe("double-entry ledger", () => {
  it("posts a balanced journal atomically", async () => {
    const journal = await transaction(async (db) =>
      postJournal(db, ctx.actor, {
        memo: "Opening cash",
        sourceType: "test",
        sourceId: "test-1",
        lines: [
          { accountCode: "1000", debit: 50_000 },
          { accountCode: "4000", credit: 50_000 },
        ],
      }),
    );
    const row = await ctx.db
      .prepare("SELECT status, total_debit_minor, total_credit_minor, posted_at FROM journal_entries WHERE id = ?")
      .get<{ status: string; total_debit_minor: number; total_credit_minor: number; posted_at: string }>(
        journal.id,
      );
    expect(row!.status).toBe("posted");
    expect(row!.total_debit_minor).toBe(50_000);
    expect(row!.total_credit_minor).toBe(50_000);
    expect(row!.posted_at).toBeTruthy();

    const lines = await ctx.db
      .prepare("SELECT debit_minor, credit_minor FROM journal_lines WHERE journal_id = ? ORDER BY line_no")
      .all<{ debit_minor: number; credit_minor: number }>(journal.id);
    expect(lines).toEqual([
      { debit_minor: 50_000, credit_minor: 0 },
      { debit_minor: 0, credit_minor: 50_000 },
    ]);
  });

  it("rejects an unbalanced journal before writing anything", async () => {
    const before = (await ctx.db.prepare("SELECT COUNT(*) AS c FROM journal_entries").get<{ c: number }>())!.c;
    await expect(
      transaction(async (db) =>
        postJournal(db, ctx.actor, {
          memo: "Broken",
          sourceType: "test",
          sourceId: "test-2",
          lines: [
            { accountCode: "1000", debit: 10_000 },
            { accountCode: "4000", credit: 9_999 },
          ],
        }),
      ),
    ).rejects.toThrow(/unbalanced/i);
    const after = (await ctx.db.prepare("SELECT COUNT(*) AS c FROM journal_entries").get<{ c: number }>())!.c;
    expect(after).toBe(before);
  });

  it("rejects a zero-value or single-line journal", async () => {
    await expect(
      transaction(async (db) =>
        postJournal(db, ctx.actor, {
          memo: "Zero",
          sourceType: "test",
          sourceId: "test-3",
          lines: [
            { accountCode: "1000", debit: 0 },
            { accountCode: "4000", credit: 0 },
          ],
        }),
      ),
    ).rejects.toThrow();
    await expect(
      transaction(async (db) =>
        postJournal(db, ctx.actor, {
          memo: "One line",
          sourceType: "test",
          sourceId: "test-4",
          lines: [{ accountCode: "1000", debit: 100 }],
        }),
      ),
    ).rejects.toThrow(/at least two/);
  });

  it("blocks a direct database post when lines do not balance", async () => {
    const org = ctx.organization.id;
    const user = ctx.user.id;
    const journalId = newId("jrn");
    const now = new Date().toISOString();
    await ctx.db
      .prepare(
        `INSERT INTO journal_entries
          (id, org_id, number, entry_date, memo, currency, status, source_type, source_id,
           total_debit_minor, total_credit_minor, created_by, created_at)
         VALUES (?, ?, 999, ?, 'DB bypass', 'USD', 'draft', 'test', ?, 100, 100, ?, ?)`,
      )
      .run(journalId, org, now.slice(0, 10), journalId, user, now);
    await ctx.db
      .prepare(
        `INSERT INTO journal_lines (id, org_id, journal_id, account_id, line_no, debit_minor, credit_minor)
         VALUES (?, ?, ?, ?, 1, 100, 0)`,
      )
      .run(newId("jnl"), org, journalId, await accountId("1000"));
    await ctx.db
      .prepare(
        `INSERT INTO journal_lines (id, org_id, journal_id, account_id, line_no, debit_minor, credit_minor)
         VALUES (?, ?, ?, ?, 2, 0, 50)`,
      )
      .run(newId("jnl"), org, journalId, await accountId("4000"));

    await expect(
      ctx.db
        .prepare("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = ?")
        .run(now, journalId),
    ).rejects.toThrow(/journal_unbalanced/i);
    const status = await ctx.db
      .prepare("SELECT status FROM journal_entries WHERE id = ?")
      .get<{ status: string }>(journalId);
    expect(status!.status).toBe("draft");
  });

  it("makes posted journals and their lines immutable", async () => {
    const journal = await transaction(async (db) =>
      postJournal(db, ctx.actor, {
        memo: "Immutable",
        sourceType: "test",
        sourceId: "test-5",
        lines: [
          { accountCode: "1000", debit: 1000 },
          { accountCode: "4000", credit: 1000 },
        ],
      }),
    );
    await expect(
      ctx.db.prepare("UPDATE journal_entries SET memo = 'tampered' WHERE id = ?").run(journal.id),
    ).rejects.toThrow(/journal_immutable/i);
    await expect(
      ctx.db.prepare("UPDATE journal_lines SET debit_minor = 1 WHERE journal_id = ? AND line_no = 1").run(journal.id),
    ).rejects.toThrow(/journal_immutable/i);
    await expect(
      ctx.db.prepare("DELETE FROM journal_lines WHERE journal_id = ?").run(journal.id),
    ).rejects.toThrow(/journal_immutable/i);
    await expect(ctx.db.prepare("DELETE FROM journal_entries WHERE id = ?").run(journal.id)).rejects.toThrow(
      /journal_immutable/i,
    );
  });

  it("posts an issuing journal and reverses it on cancellation", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 250_000 });

    const journals = await ctx.db
      .prepare(
        "SELECT id, source_type, total_debit_minor, reversed_by_journal_id FROM journal_entries WHERE org_id = ? AND source_id = ? ORDER BY number",
      )
      .all<{ id: string; source_type: string; total_debit_minor: number; reversed_by_journal_id: string | null }>(
        ctx.organization.id,
        invoice.id,
      );
    expect(journals).toHaveLength(1);
    expect(journals[0].total_debit_minor).toBe(250_000);

    await cancelInvoice(ctx.actor, invoice.id, "Issued in error");
    const after = await ctx.db
      .prepare(
        "SELECT source_type, reversed_by_journal_id FROM journal_entries WHERE org_id = ? AND source_id = ? ORDER BY number",
      )
      .all<{ source_type: string; reversed_by_journal_id: string | null }>(ctx.organization.id, invoice.id);
    expect(after).toHaveLength(2);
    expect(after[0].reversed_by_journal_id).toBeTruthy();
    expect(after[1].source_type).toBe("invoice_cancel");

    const detail = await getInvoice(ctx.actor, invoice.id);
    expect(detail.invoice.status).toBe("cancelled");
    await expect(cancelInvoice(ctx.actor, invoice.id, "Again")).rejects.toThrow(/already cancelled/i);

    const trial = await trialBalance(ctx.actor);
    const ar = trial.rows.find((r) => r.code === "1100")!;
    expect(ar.signed_balance_minor).toBe(0);
    expect(trial.balanced).toBe(true);
  });

  it("refuses to reverse the same journal twice", async () => {
    const journal = await transaction(async (db) =>
      postJournal(db, ctx.actor, {
        memo: "Reverse me",
        sourceType: "test",
        sourceId: "test-6",
        lines: [
          { accountCode: "1000", debit: 500 },
          { accountCode: "4000", credit: 500 },
        ],
      }),
    );
    await transaction(async (db) =>
      reverseJournal(db, ctx.actor, journal.id, {
        memo: "Reversal",
        sourceType: "test_reversal",
        sourceId: "test-6",
      }),
    );
    await expect(
      transaction(async (db) =>
        reverseJournal(db, ctx.actor, journal.id, {
          memo: "Reversal again",
          sourceType: "test_reversal",
          sourceId: "test-6",
        }),
      ),
    ).rejects.toThrow(/already been reversed/i);
    const reversals = await ctx.db
      .prepare("SELECT COUNT(*) AS c FROM journal_entries WHERE reversal_of = ?")
      .get<{ c: number }>(journal.id);
    expect(reversals!.c).toBe(1);
  });

  it("prevents financial edits to issued invoices", async () => {
    const invoice = await createTestInvoice(ctx.actor, { amount: 12_345 });
    await expect(
      ctx.db.prepare("UPDATE invoices SET total_minor = 1, subtotal_minor = 1 WHERE id = ?").run(invoice.id),
    ).rejects.toThrow(/invoice_immutable/i);
    await expect(ctx.db.prepare("DELETE FROM invoices WHERE id = ?").run(invoice.id)).rejects.toThrow(
      /invoice_immutable/i,
    );
    await expect(
      ctx.db.prepare("UPDATE invoice_lines SET unit_price_minor = 1 WHERE invoice_id = ?").run(invoice.id),
    ).rejects.toThrow(/invoice_immutable/i);
  });

  it("only allows draft invoices to be edited", async () => {
    const invoice = await createTestInvoice(ctx.actor, { amount: 5000, status: "draft" });
    await ctx.db.prepare("UPDATE invoices SET notes = 'edited draft' WHERE id = ?").run(invoice.id);
    const row = await ctx.db
      .prepare("SELECT notes FROM invoices WHERE id = ?")
      .get<{ notes: string }>(invoice.id);
    expect(row!.notes).toBe("edited draft");
    const journals = await ctx.db
      .prepare("SELECT COUNT(*) AS c FROM journal_entries WHERE source_id = ?")
      .get<{ c: number }>(invoice.id);
    expect(journals!.c).toBe(0);
  });
});
