import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db";
import { newId } from "@/lib/ids";
import { recordPayment, refundPayment } from "@/server/payments";
import { confirmImport, uploadStatementImport } from "@/server/imports";
import {
  autoReconcile,
  confirmReconciliation,
  getCandidates,
  recordPaymentFromStatement,
  reconciliationSummary,
  rejectReconciliation,
  unreconcile,
} from "@/server/reconciliation";
import { bootstrap, createTestCustomer, createTestInvoice, type Bootstrap } from "./helpers";

let ctx: Bootstrap;

beforeEach(async () => {
  ctx = await bootstrap("owner");
});
afterAll(async () => await closeDb());

async function statement(date: string, description: string, amount: string, reference: string) {
  const text = [
    "Date,Description,Amount,Reference,Counterparty",
    `${date},"${description}",${amount},${reference},Test Customer`,
  ].join("\n");
  const uploaded = await uploadStatementImport(ctx.actor, {
    filename: `${newId("stmt")}.csv`,
    size: Buffer.byteLength(text),
    buffer: Buffer.from(text),
  });
  await confirmImport(ctx.actor, uploaded.importId, {});
  return await ctx.db
    .prepare("SELECT * FROM statement_transactions WHERE org_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(ctx.organization.id) as {
    id: string;
    amount_minor: number;
    txn_date: string;
    external_ref: string;
    status: string;
  };
}

describe("explainable reconciliation", () => {
  it("suggests an exact match with reasons and requires confirmation", async () => {
    const customer = await createTestCustomer(ctx.actor);
    await createTestInvoice(ctx.actor, { customer, amount: 125_000 });
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 125_000,
      method: "bank_transfer",
      receivedAt: "2026-03-01",
      reference: "REF-1001",
    });
    const txn = await statement("2026-03-01", "Wire received", "1250.00", "REF-1001");

    const candidates = await getCandidates(ctx.actor, txn.id);
    expect(candidates.candidates.length).toBeGreaterThan(0);
    const best = candidates.candidates[0];
    expect(best.paymentId).toBe(payment.paymentId);
    expect(best.exactAmount).toBe(true);
    expect(best.referenceExact).toBe(true);
    expect(best.score).toBeGreaterThanOrEqual(80);
    expect(best.autoEligible).toBe(false); // auto policy is off by default
    expect(best.reasons.some((r) => r.code === "amount_exact")).toBe(true);
    expect(candidates.transaction.status).toBe("unmatched");

    await expect(confirmReconciliation(ctx.actor, {
        statementTransactionId: txn.id,
        matches: [{ paymentId: payment.paymentId, amountMinor: 100_000 }],
      })).rejects.toThrow(/sum exactly/i);

    const confirmed = await confirmReconciliation(ctx.actor, {
      statementTransactionId: txn.id,
      matches: [{ paymentId: payment.paymentId, amountMinor: 125_000 }],
    });
    expect(confirmed.score).toBeGreaterThan(0);
    expect(
      (await ctx.db.prepare("SELECT status FROM statement_transactions WHERE id = ?").get(txn.id) as { status: string })
        .status,
    ).toBe("matched");
    await expect(confirmReconciliation(ctx.actor, {
        statementTransactionId: txn.id,
        matches: [{ paymentId: payment.paymentId, amountMinor: 125_000 }],
      })).rejects.toThrow(/already reconciled/i);

    const again = await getCandidates(ctx.actor, txn.id);
    expect(again.confirmed?.attemptId).toBe(confirmed.attemptId);
    expect(again.confirmed?.matches[0].amountMinor).toBe(125_000);

    const summary = await reconciliationSummary(ctx.actor);
    expect(summary.matchedCount).toBe(1);
    expect(summary.unmatchedCount).toBe(0);
  });

  it("enforces one confirmed reconciliation per statement transaction in the database", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 10_000,
      method: "cash",
      receivedAt: "2026-03-02",
      reference: "REF-DB",
    });
    const txn = await statement("2026-03-02", "Cash deposit", "100.00", "REF-DB");
    await confirmReconciliation(ctx.actor, {
      statementTransactionId: txn.id,
      matches: [{ paymentId: payment.paymentId, amountMinor: 10_000 }],
    });
    await expect(ctx.db
        .prepare(
          `INSERT INTO reconciliation_attempts
            (id, org_id, statement_transaction_id, status, match_type, total_amount_minor, score,
             origin, explanation_json, created_by, created_at, decided_at)
           VALUES (?, ?, ?, 'confirmed', 'single', 10000, 90, 'manual', '{}', ?, ?, ?)`,
        )
        .run(newId("rec"), ctx.organization.id, txn.id, ctx.user.id, new Date().toISOString(), new Date().toISOString())).rejects.toThrow(/duplicate key value violates unique constraint/i);
  });

  it("undoes a reconciliation without deleting its history", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 5000,
      method: "cash",
      receivedAt: "2026-03-03",
      reference: "REF-U",
    });
    const txn = await statement("2026-03-03", "Deposit", "50.00", "REF-U");
    const confirmed = await confirmReconciliation(ctx.actor, {
      statementTransactionId: txn.id,
      matches: [{ paymentId: payment.paymentId, amountMinor: 5000 }],
    });
    await unreconcile(ctx.actor, confirmed.attemptId, "Matched to the wrong deposit");
    const attempt = await ctx.db
      .prepare("SELECT status, reversed_at FROM reconciliation_attempts WHERE id = ?")
      .get(confirmed.attemptId) as { status: string; reversed_at: string | null };
    expect(attempt.status).toBe("reversed");
    expect(attempt.reversed_at).toBeTruthy();
    expect(
      (await ctx.db.prepare("SELECT status FROM statement_transactions WHERE id = ?").get(txn.id) as { status: string })
        .status,
    ).toBe("unmatched");
    await expect(unreconcile(ctx.actor, confirmed.attemptId, "Again")).rejects.toThrow(/only confirmed/i);

    const reconfirmed = await confirmReconciliation(ctx.actor, {
      statementTransactionId: txn.id,
      matches: [{ paymentId: payment.paymentId, amountMinor: 5000 }],
    });
    expect(reconfirmed.attemptId).not.toBe(confirmed.attemptId);
  });

  it("supports a human-confirmed split across payments", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const p1 = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 30_000,
      method: "bank_transfer",
      receivedAt: "2026-03-04",
      reference: "SPLIT-A",
    });
    const p2 = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 20_000,
      method: "bank_transfer",
      receivedAt: "2026-03-04",
      reference: "SPLIT-B",
    });
    const txn = await statement("2026-03-04", "Combined deposit", "500.00", "BATCH-1");
    const candidates = await getCandidates(ctx.actor, txn.id);
    expect(candidates.splits.length).toBeGreaterThan(0);
    const split = candidates.splits[0];
    expect(split.matches.reduce((acc, m) => acc + m.amountMinor, 0)).toBe(50_000);

    const confirmed = await confirmReconciliation(ctx.actor, {
      statementTransactionId: txn.id,
      matches: [
        { paymentId: p1.paymentId, amountMinor: 30_000 },
        { paymentId: p2.paymentId, amountMinor: 20_000 },
      ],
    });
    const attempt = await ctx.db
      .prepare("SELECT match_type, total_amount_minor FROM reconciliation_attempts WHERE id = ?")
      .get(confirmed.attemptId) as { match_type: string; total_amount_minor: number };
    expect(attempt.match_type).toBe("split");
    expect(attempt.total_amount_minor).toBe(50_000);
  });

  it("refuses to exceed the payment's remaining reconcilable amount", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 10_000,
      method: "cash",
      receivedAt: "2026-03-05",
      reference: "CAP-1",
    });
    const txn = await statement("2026-03-05", "Deposit", "100.00", "CAP-1");
    await confirmReconciliation(ctx.actor, {
      statementTransactionId: txn.id,
      matches: [{ paymentId: payment.paymentId, amountMinor: 10_000 }],
    });
    const secondTxn = await statement("2026-03-06", "Deposit again", "100.00", "CAP-2");
    await expect(confirmReconciliation(ctx.actor, {
        statementTransactionId: secondTxn.id,
        matches: [{ paymentId: payment.paymentId, amountMinor: 10_000 }],
      })).rejects.toThrow(/only has|left to reconcile/i);
  });

  it("requires explicit acknowledgement of duplicate statement fingerprints", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 7000,
      method: "cash",
      receivedAt: "2026-03-07",
      reference: "DUP-1",
    });
    const first = await statement("2026-03-07", "Deposit", "70.00", "DUP-1");
    const importId = (await ctx.db.prepare("SELECT import_id FROM statement_transactions WHERE id = ?").get(first.id) as {
      import_id: string;
    }).import_id;
    const raw = await ctx.db.prepare("SELECT raw_json, fingerprint FROM statement_transactions WHERE id = ?").get(first.id) as {
      raw_json: string;
      fingerprint: string;
    };
    const secondId = newId("stx");
    await ctx.db
      .prepare(
        `INSERT INTO statement_transactions
          (id, org_id, import_id, row_number, txn_date, description, amount_minor, currency,
           external_ref, counterparty, fingerprint, status, raw_json, created_at)
         VALUES (?, ?, ?, 99, '2026-03-07', 'Deposit', 7000, 'USD', 'DUP-1', 'Test Customer', ?, 'unmatched', ?, ?)`,
      )
      .run(secondId, ctx.organization.id, importId, raw.fingerprint, raw.raw_json, new Date().toISOString());

    const candidates = await getCandidates(ctx.actor, secondId);
    expect(candidates.duplicateTransactions.length).toBe(1);
    await expect(confirmReconciliation(ctx.actor, {
        statementTransactionId: secondId,
        matches: [{ paymentId: payment.paymentId, amountMinor: 7000 }],
      })).rejects.toThrow(/looks like a duplicate/i);

    const confirmed = await confirmReconciliation(ctx.actor, {
      statementTransactionId: secondId,
      matches: [{ paymentId: payment.paymentId, amountMinor: 7000 }],
      acknowledgeDuplicate: true,
    });
    expect(confirmed.attemptId).toBeTruthy();
  });

  it("records a statement inflow as a payment and reconciles it atomically", async () => {
    const txn = await statement("2026-03-08", "Unknown wire", "321.00", "WIRE-9");
    const result = await recordPaymentFromStatement(ctx.actor, txn.id);
    const payment = await ctx.db
      .prepare("SELECT source, provider, status FROM payments WHERE id = ?")
      .get(result.paymentId) as { source: string; provider: string; status: string };
    expect(payment.source).toBe("bank_statement");
    expect(payment.provider).toBe("bank_statement");
    expect(payment.status).toBe("unallocated");
    const reloaded = await getCandidates(ctx.actor, txn.id);
    expect(reloaded.confirmed?.attemptId).toBe(result.attemptId);
  });

  it("blocks refunds while a payment has a confirmed reconciliation", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 10_000,
      method: "cash",
      receivedAt: "2026-03-10",
      reference: "REF-GUARD",
    });
    const txn = await statement("2026-03-10", "Deposit", "100.00", "REF-GUARD");
    await confirmReconciliation(ctx.actor, {
      statementTransactionId: txn.id,
      matches: [{ paymentId: payment.paymentId, amountMinor: 10_000 }],
    });
    await expect(refundPayment(ctx.actor, payment.paymentId, 1000, "Refund")).rejects.toThrow(/Unreconcile.*refund/i);
  });

  it("refuses automatic matching unless the organization opts in", async () => {
    await expect(autoReconcile(ctx.actor)).rejects.toThrow(/disabled/i);
  });

  it("records a rejected suggestion with its reason", async () => {
    const customer = await createTestCustomer(ctx.actor);
    await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 11_000,
      method: "cash",
      receivedAt: "2026-03-09",
      reference: "REJ-1",
    });
    const txn = await statement("2026-03-09", "Deposit", "110.00", "REJ-1");
    const rejected = await rejectReconciliation(ctx.actor, txn.id, "Customer disputes this receipt", 80);
    const row = await ctx.db
      .prepare("SELECT status, notes FROM reconciliation_attempts WHERE id = ?")
      .get(rejected.attemptId) as { status: string; notes: string };
    expect(row.status).toBe("rejected");
    expect(row.notes).toMatch(/disputes/);
    expect(
      (await ctx.db.prepare("SELECT status FROM statement_transactions WHERE id = ?").get(txn.id) as { status: string })
        .status,
    ).toBe("unmatched");
  });
});
