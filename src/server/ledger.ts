import { getDb, nowIso, todayIso, transaction, type Db } from "@/db";
import { AppError, notFound, validation } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { assertMinor } from "@/lib/money";
import { requireCapability, type ServiceActor } from "@/lib/actor";
import { recordAudit } from "@/server/audit";
import { nextSequence, type OrganizationRow } from "@/server/orgs";

export interface LedgerLineInput {
  accountCode: string;
  debit?: number;
  credit?: number;
  memo?: string;
}

export interface PostJournalInput {
  entryDate?: string;
  memo: string;
  sourceType: string;
  sourceId: string;
  lines: LedgerLineInput[];
}

export interface PostedJournal {
  id: string;
  number: number;
  entryDate: string;
  memo: string;
}

async function functionalCurrency(db: Db, orgId: string): Promise<string> {
  const org = await db.prepare("SELECT base_currency FROM organizations WHERE id = ?").get(orgId) as
    | { base_currency: string }
    | undefined;
  if (!org) throw notFound("Organization");
  return org.base_currency;
}

/**
 * Post a balanced journal atomically. The database independently verifies the
 * balance in trg_journal_post_validation, so a malformed post cannot persist
 * even if this function were bypassed.
 */
export async function postJournal(
  db: Db,
  actor: ServiceActor,
  input: PostJournalInput,
  options: { skipAudit?: boolean; reversalOf?: string } = {},
) {
  requireCapability(actor, "ledger:post");
  if (!input.lines || input.lines.length < 2) {
    throw new AppError("unbalanced_journal", 422, "A journal requires at least two lines");
  }
  let totalDebit = 0;
  let totalCredit = 0;
  for (const [index, line] of input.lines.entries()) {
    const debit = line.debit ?? 0;
    const credit = line.credit ?? 0;
    assertMinor(debit, `line ${index + 1} debit`);
    assertMinor(credit, `line ${index + 1} credit`);
    if (debit < 0 || credit < 0) throw validation("Journal amounts must be non-negative");
    if ((debit > 0 ? 1 : 0) + (credit > 0 ? 1 : 0) !== 1) {
      throw validation("Each journal line must have exactly one of debit or credit");
    }
    totalDebit += debit;
    totalCredit += credit;
  }
  if (totalDebit !== totalCredit) {
    throw new AppError(
      "unbalanced_journal",
      422,
      `Journal is unbalanced: debits ${totalDebit} vs credits ${totalCredit}`,
    );
  }
  if (totalDebit === 0) throw new AppError("unbalanced_journal", 422, "Journal value cannot be zero");

  const currency = await functionalCurrency(db, actor.orgId);
  const accounts = new Map<string, { id: string; name: string }>();
  for (const line of input.lines) {
    const account = await db.prepare("SELECT id, name FROM accounts WHERE org_id = ? AND code = ?").get(actor.orgId, line.accountCode) as { id: string; name: string } | undefined;
    if (!account) throw validation(`Unknown account code ${line.accountCode}`);
    accounts.set(line.accountCode, account);
  }

  const journalId = newId("jrn");
  const entryDate = input.entryDate ?? todayIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) throw validation("Journal date must be YYYY-MM-DD");
  const number = await nextSequence(db, actor.orgId, "journal");
  const createdAt = nowIso();

  await db.prepare(`INSERT INTO journal_entries
    (id, org_id, number, entry_date, memo, currency, status, source_type, source_id,
     total_debit_minor, total_credit_minor, reversal_of, created_by, created_at)
   VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`).run(journalId,
  actor.orgId,
  number,
  entryDate,
  input.memo,
  currency,
  input.sourceType,
  input.sourceId,
  totalDebit,
  totalCredit,
  options.reversalOf ?? null,
  actor.userId,
  createdAt,);

  const insertLine = db.prepare(
    `INSERT INTO journal_lines
      (id, org_id, journal_id, account_id, line_no, debit_minor, credit_minor, memo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [index, line] of input.lines.entries()) {
    await insertLine.run(
      newId("jnl"),
      actor.orgId,
      journalId,
      accounts.get(line.accountCode)!.id,
      index + 1,
      line.debit ?? 0,
      line.credit ?? 0,
      line.memo ?? input.memo,
    );
  }

  await db.prepare("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = ?").run(nowIso(),
  journalId,);

  if (!options.skipAudit) {
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "journal.posted",
      entityType: "journal_entry",
      entityId: journalId,
      summary: `${input.memo} — ${totalDebit} ${currency}`,
      metadata: {
        number,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        lines: input.lines.length,
      },
    });
  }

  return { id: journalId, number, entryDate, memo: input.memo };
}

export async function reverseJournal(
  db: Db,
  actor: ServiceActor,
  originalId: string,
  options: { memo: string; sourceType: string; sourceId: string; entryDate?: string },
) {
  requireCapability(actor, "ledger:post");
  const original = await db.prepare("SELECT * FROM journal_entries WHERE id = ? AND org_id = ?").get(originalId, actor.orgId) as
    | {
        id: string;
        status: string;
        reversed_by_journal_id: string | null;
        memo: string;
        currency: string;
      }
    | undefined;
  if (!original) throw notFound("Journal entry");
  if (original.status !== "posted") throw validation("Only posted journals can be reversed");
  if (original.reversed_by_journal_id) {
    throw new AppError("conflict", 409, "This journal has already been reversed");
  }
  const lines = await db.prepare(`SELECT a.code, jl.debit_minor, jl.credit_minor
   FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
   WHERE jl.journal_id = ? ORDER BY jl.line_no`).all(originalId) as { code: string; debit_minor: number; credit_minor: number }[];
  if (lines.length === 0) throw new AppError("conflict", 409, "Original journal has no lines");

  const reversal = await postJournal(
    db,
    actor,
    {
      entryDate: options.entryDate,
      memo: options.memo,
      sourceType: options.sourceType,
      sourceId: options.sourceId,
      lines: lines.map((l) => ({
        accountCode: l.code,
        debit: l.credit_minor,
        credit: l.debit_minor,
      })),
    },
    { skipAudit: true, reversalOf: originalId },
  );

  await db.prepare("UPDATE journal_entries SET reversed_by_journal_id = ? WHERE id = ?").run(reversal.id,
  originalId,);

  await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
    action: "journal.reversed",
    entityType: "journal_entry",
    entityId: originalId,
    summary: `Reversed journal: ${options.memo}`,
    metadata: { reversalJournalId: reversal.id, reversalNumber: reversal.number },
  });
  return reversal;
}

export interface JournalListRow {
  id: string;
  number: number;
  entry_date: string;
  memo: string;
  currency: string;
  status: string;
  source_type: string;
  source_id: string;
  total_debit_minor: number;
  total_credit_minor: number;
  reversal_of: string | null;
  reversed_by_journal_id: string | null;
  created_at: string;
  created_by_name: string;
}

export async function listJournals(
  actor: ServiceActor,
  query: { limit?: number; sourceType?: string; sourceId?: string } = {},
) {
  const db = getDb();
  const limit = Math.min(500, Math.max(1, query.limit ?? 200));
  if (query.sourceType && query.sourceId) {
    return await db.prepare(`SELECT j.*, u.name AS created_by_name FROM journal_entries j
     JOIN users u ON u.id = j.created_by
     WHERE j.org_id = ? AND j.source_type = ? AND j.source_id = ?
     ORDER BY j.number`).all(actor.orgId, query.sourceType, query.sourceId) as JournalListRow[];
  }
  return await db.prepare(`SELECT j.*, u.name AS created_by_name FROM journal_entries j
   JOIN users u ON u.id = j.created_by
   WHERE j.org_id = ? ORDER BY j.number DESC LIMIT ?`).all(actor.orgId, limit) as JournalListRow[];
}

export async function getJournal(actor: ServiceActor, id: string) {
  const db = getDb();
  const journal = await db.prepare(`SELECT j.*, u.name AS created_by_name FROM journal_entries j
   JOIN users u ON u.id = j.created_by WHERE j.id = ? AND j.org_id = ?`).get(id, actor.orgId) as (JournalListRow & { posted_at: string | null }) | undefined;
  if (!journal) throw notFound("Journal entry");
  const lines = await db.prepare(`SELECT jl.*, a.code, a.name AS account_name, a.type
   FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
   WHERE jl.journal_id = ? AND jl.org_id = ? ORDER BY jl.line_no`).all(id, actor.orgId);
  return { journal, lines };
}

export async function trialBalance(actor: ServiceActor, asOf?: string) {
  const db = getDb();
  const accounts = await db.prepare(`SELECT a.id, a.code, a.name, a.type, a.normal_balance,
          COALESCE((
            SELECT SUM(jl.debit_minor) FROM journal_lines jl
            JOIN journal_entries je ON je.id = jl.journal_id
            WHERE jl.account_id = a.id AND je.status = 'posted'
              AND (?::text IS NULL OR je.entry_date <= ?)
          ), 0) AS debit_minor,
          COALESCE((
            SELECT SUM(jl.credit_minor) FROM journal_lines jl
            JOIN journal_entries je ON je.id = jl.journal_id
            WHERE jl.account_id = a.id AND je.status = 'posted'
              AND (?::text IS NULL OR je.entry_date <= ?)
          ), 0) AS credit_minor
   FROM accounts a
   WHERE a.org_id = ?
   ORDER BY a.code`).all(asOf ?? null, asOf ?? null, asOf ?? null, asOf ?? null, actor.orgId) as Array<{
    id: string;
    code: string;
    name: string;
    type: string;
    normal_balance: string;
    debit_minor: number;
    credit_minor: number;
  }>;
  let totalDebit = 0;
  let totalCredit = 0;
  const rows = accounts.map((a) => {
    const signed = a.debit_minor - a.credit_minor;
    const balance = a.normal_balance === "debit" ? signed : -signed;
    totalDebit += a.debit_minor;
    totalCredit += a.credit_minor;
    return { ...a, signed_balance_minor: signed, display_balance_minor: balance };
  });
  return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit, asOf: asOf ?? null };
}
