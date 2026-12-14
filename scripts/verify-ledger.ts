import { closeDb, getDb } from "@/db";
import { verifyAuditChain } from "@/server/audit";

async function main() {
try {
  process.loadEnvFile?.(".env.local");
} catch {
  // optional
}
const db = getDb();

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const checks: Check[] = [];

async function check(name: string, sql: string): Promise<void> {
  const row = await db.prepare(sql).get<{ n: number }>();
  const n = row?.n ?? 0;
  checks.push({ name, ok: n === 0, detail: `${n} violation(s)` });
}

await check(
  "Posted journals are balanced",
  `SELECT COUNT(*) AS n FROM journal_entries j
   WHERE j.status = 'posted'
     AND (j.total_debit_minor <> j.total_credit_minor
       OR j.total_debit_minor <> (SELECT COALESCE(SUM(debit_minor),0) FROM journal_lines WHERE journal_id = j.id)
       OR j.total_credit_minor <> (SELECT COALESCE(SUM(credit_minor),0) FROM journal_lines WHERE journal_id = j.id))`,
);
await check(
  "Journal lines belong to the journal's organization",
  `SELECT COUNT(*) AS n FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_id
   WHERE jl.org_id <> je.org_id`,
);
await check(
  "Journal lines reference accounts in the same organization",
  `SELECT COUNT(*) AS n FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
   WHERE jl.org_id <> a.org_id`,
);
await check(
  "Invoice formula total = subtotal + tax",
  `SELECT COUNT(*) AS n FROM invoices WHERE total_minor <> subtotal_minor + tax_minor`,
);
await check(
  "Invoice outstanding never negative",
  `SELECT COUNT(*) AS n FROM v_invoice_balances WHERE status = 'issued' AND outstanding_minor < 0`,
);
await check(
  "Allocations do not exceed payment amounts",
  `SELECT COUNT(*) AS n FROM (
     SELECT p.id FROM payments p
     LEFT JOIN (SELECT payment_id, SUM(amount_minor) AS allocated FROM allocations WHERE reversed_at IS NULL GROUP BY payment_id) a ON a.payment_id = p.id
     LEFT JOIN (SELECT payment_id, SUM(amount_minor) AS refunded FROM refunds GROUP BY payment_id) r ON r.payment_id = p.id
     WHERE COALESCE(a.allocated,0) + COALESCE(r.refunded,0) > p.amount_minor
   ) bad`,
);
await check(
  "Allocations do not exceed invoice totals",
  `SELECT COUNT(*) AS n FROM (
     SELECT i.id FROM invoices i
     LEFT JOIN (SELECT invoice_id, SUM(amount_minor) AS allocated FROM allocations WHERE reversed_at IS NULL GROUP BY invoice_id) a ON a.invoice_id = i.id
     LEFT JOIN (SELECT invoice_id, SUM(amount_minor) AS adjusted FROM invoice_adjustments WHERE reversed_at IS NULL GROUP BY invoice_id) adj ON adj.invoice_id = i.id
     WHERE COALESCE(a.allocated,0) + COALESCE(adj.adjusted,0) > i.total_minor
   ) bad`,
);
await check(
  "Confirmed reconciliations sum to the statement amount",
  `SELECT COUNT(*) AS n FROM reconciliation_attempts ra
   WHERE ra.status = 'confirmed'
     AND ra.total_amount_minor <> (SELECT COALESCE(SUM(amount_minor),0) FROM reconciliation_matches WHERE attempt_id = ra.id)`,
);
await check(
  "A statement transaction has at most one confirmed reconciliation",
  `SELECT COUNT(*) AS n FROM (
     SELECT statement_transaction_id FROM reconciliation_attempts WHERE status = 'confirmed'
     GROUP BY statement_transaction_id HAVING COUNT(*) > 1
   ) bad`,
);
await check(
  "Confirmed reconciliation matches reference payments in the same organization",
  `SELECT COUNT(*) AS n FROM reconciliation_matches rm
   JOIN payments p ON p.id = rm.payment_id
   WHERE rm.org_id <> p.org_id`,
);
await check(
  "Matched statement transactions have a confirmed reconciliation",
  `SELECT COUNT(*) AS n FROM statement_transactions st
   WHERE st.status = 'matched' AND NOT EXISTS (
     SELECT 1 FROM reconciliation_attempts ra WHERE ra.statement_transaction_id = st.id AND ra.status = 'confirmed'
   )`,
);
await check(
  "Customers are never cross-tenant on invoices",
  `SELECT COUNT(*) AS n FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.org_id <> c.org_id`,
);

const orgs = await db.prepare("SELECT id, name FROM organizations").all<{ id: string; name: string }>();
for (const org of orgs) {
  const result = await verifyAuditChain(db, org.id);
  checks.push({
    name: `Audit hash chain intact — ${org.name}`,
    ok: result.ok,
    detail: result.ok ? `${result.checked} events` : `${result.reason} at ${result.brokenAt}`,
  });
}

const trial = await db
  .prepare(
    `SELECT COALESCE(SUM(jl.debit_minor),0) AS debit, COALESCE(SUM(jl.credit_minor),0) AS credit
     FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_id WHERE je.status = 'posted'`,
  )
  .get<{ debit: number; credit: number }>();
checks.push({
  name: "Trial balance debits equal credits",
  ok: trial?.debit === trial?.credit,
  detail: `${trial?.debit ?? 0} debit / ${trial?.credit ?? 0} credit`,
});

const failed = checks.filter((c) => !c.ok);
for (const c of checks) {
  console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name} — ${c.detail}`);
}
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed.`);
await closeDb();
process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
