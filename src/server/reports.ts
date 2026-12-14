import { getDb, todayIso, addDays } from "@/db";
import { AppError } from "@/lib/errors";
import { requireCapability, type ServiceActor } from "@/lib/actor";
import { can } from "@/lib/rbac";
import { parseSettings } from "@/server/orgs";
import { trialBalance } from "@/server/ledger";
import { paymentMethodDistribution } from "@/server/payments";

export interface DateRange {
  from: string;
  to: string;
}

export function resolveRange(from?: string | null, to?: string | null): DateRange {
  const end = /^\d{4}-\d{2}-\d{2}$/.test(to ?? "") ? to! : todayIso();
  const start = /^\d{4}-\d{2}-\d{2}$/.test(from ?? "") ? from! : addDays(end, -29);
  return { from: start, to: end };
}

function daysInRange(range: DateRange): string[] {
  const out: string[] = [];
  let cursor = range.from;
  while (cursor <= range.to) {
    out.push(cursor);
    cursor = addDays(cursor, 1);
    if (out.length > 800) break;
  }
  return out;
}

function monthsInRange(range: DateRange): string[] {
  const out: string[] = [];
  let cursor = `${range.from.slice(0, 7)}-01`;
  const end = `${range.to.slice(0, 7)}-01`;
  while (cursor <= end) {
    out.push(cursor.slice(0, 7));
    const d = new Date(`${cursor}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + 1);
    cursor = d.toISOString().slice(0, 10);
    if (out.length > 120) break;
  }
  return out;
}

async function collectionsTotal(actor: ServiceActor, range: DateRange) {
  return await getDb().prepare(`SELECT COALESCE(SUM(amount_minor), 0) AS total, COUNT(*) AS count
   FROM payments WHERE org_id = ? AND status <> 'reversed'
     AND substr(received_at, 1, 10) BETWEEN ? AND ?`).get(actor.orgId, range.from, range.to) as { total: number; count: number };
}

export async function collectionsSeries(actor: ServiceActor, range: DateRange) {
  const db = getDb();
  const span = Math.round(
    (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000,
  );
  const monthly = span > 62;
  if (monthly) {
    const rows = await db.prepare(`SELECT substr(received_at, 1, 7) AS period, SUM(amount_minor) AS total, COUNT(*) AS count
     FROM payments WHERE org_id = ? AND status <> 'reversed'
       AND substr(received_at, 1, 10) BETWEEN ? AND ?
     GROUP BY period ORDER BY period`).all(actor.orgId, range.from, range.to) as Array<{ period: string; total: number; count: number }>;
    const map = new Map(rows.map((r) => [r.period, r]));
    return {
      granularity: "month" as const,
      points: monthsInRange(range).map((period) => ({
        period,
        total: map.get(period)?.total ?? 0,
        count: map.get(period)?.count ?? 0,
      })),
    };
  }
  const rows = await db.prepare(`SELECT substr(received_at, 1, 10) AS period, SUM(amount_minor) AS total, COUNT(*) AS count
   FROM payments WHERE org_id = ? AND status <> 'reversed'
     AND substr(received_at, 1, 10) BETWEEN ? AND ?
   GROUP BY period ORDER BY period`).all(actor.orgId, range.from, range.to) as Array<{ period: string; total: number; count: number }>;
  const map = new Map(rows.map((r) => [r.period, r]));
  return {
    granularity: "day" as const,
    points: daysInRange(range).map((period) => ({
      period,
      total: map.get(period)?.total ?? 0,
      count: map.get(period)?.count ?? 0,
    })),
  };
}

export async function agingReport(actor: ServiceActor) {
  const db = getDb();
  const today = todayIso();
  const rows = await db.prepare(`SELECT
    CASE
      WHEN due_date >= ? THEN 'Current'
      WHEN due_date >= ? THEN '1–30 days'
      WHEN due_date >= ? THEN '31–60 days'
      WHEN due_date >= ? THEN '61–90 days'
      ELSE '90+ days'
    END AS bucket,
    COUNT(*) AS invoice_count,
    SUM(outstanding_minor) AS outstanding_minor
   FROM v_invoice_balances
   WHERE org_id = ? AND status = 'issued' AND outstanding_minor > 0
   GROUP BY bucket`).all(today, addDays(today, -30), addDays(today, -60), addDays(today, -90), actor.orgId) as Array<{
    bucket: string;
    invoice_count: number;
    outstanding_minor: number;
  }>;
  const order = ["Current", "1–30 days", "31–60 days", "61–90 days", "90+ days"];
  const map = new Map(rows.map((r) => [r.bucket, r]));
  return order.map((bucket) => ({
    bucket,
    invoice_count: map.get(bucket)?.invoice_count ?? 0,
    outstanding_minor: map.get(bucket)?.outstanding_minor ?? 0,
  }));
}

export async function overdueInvoices(actor: ServiceActor, limit = 20) {
  return await getDb().prepare(`SELECT b.*, c.name AS customer_name, c.email AS customer_email,
    (?::date - b.due_date::date) AS days_overdue
   FROM v_invoice_balances b JOIN customers c ON c.id = b.customer_id
   WHERE b.org_id = ? AND b.status = 'issued' AND b.outstanding_minor > 0 AND b.due_date < ?
   ORDER BY b.due_date ASC LIMIT ?`).all(todayIso(), actor.orgId, todayIso(), limit) as Array<Record<string, unknown>>;
}

export async function customerBalances(actor: ServiceActor, limit = 10) {
  return await getDb().prepare(`SELECT c.id, c.name,
    COALESCE(SUM(CASE WHEN b.status = 'issued' THEN b.outstanding_minor ELSE 0 END), 0) AS outstanding_minor,
    COALESCE(SUM(CASE WHEN b.status = 'issued' AND b.due_date < ? THEN b.outstanding_minor ELSE 0 END), 0) AS overdue_minor,
    COUNT(CASE WHEN b.status = 'issued' AND b.outstanding_minor > 0 THEN 1 END) AS open_invoices
   FROM customers c LEFT JOIN v_invoice_balances b ON b.customer_id = c.id
   WHERE c.org_id = ? AND c.status = 'active'
   GROUP BY c.id HAVING outstanding_minor > 0
   ORDER BY outstanding_minor DESC LIMIT ?`).all(todayIso(), actor.orgId, limit) as Array<{
    id: string;
    name: string;
    outstanding_minor: number;
    overdue_minor: number;
    open_invoices: number;
  }>;
}

export async function unallocatedReport(actor: ServiceActor, limit = 100) {
  return await getDb().prepare(`SELECT p.id, p.received_at, p.reference, p.method, p.source, p.currency,
          pb.amount_minor, pb.unallocated_minor, c.name AS customer_name
   FROM v_payment_balances pb JOIN payments p ON p.id = pb.id
   LEFT JOIN customers c ON c.id = p.customer_id
   WHERE pb.org_id = ? AND pb.status <> 'reversed' AND pb.unallocated_minor > 0
   ORDER BY pb.unallocated_minor DESC LIMIT ?`).all(actor.orgId, limit) as Array<Record<string, unknown>>;
}

export async function reconciliationReport(actor: ServiceActor, range: DateRange) {
  const db = getDb();
  const status = await db.prepare(`SELECT status, COUNT(*) AS count, COALESCE(SUM(amount_minor), 0) AS total_minor
   FROM statement_transactions
   WHERE org_id = ? AND txn_date BETWEEN ? AND ?
   GROUP BY status`).all(actor.orgId, range.from, range.to) as Array<{
    status: string;
    count: number;
    total_minor: number;
  }>;
  const attempts = await db.prepare(`SELECT
    SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
    SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
    SUM(CASE WHEN status = 'reversed' THEN 1 ELSE 0 END) AS reversed,
    COALESCE(AVG(CASE WHEN status = 'confirmed' THEN score END), 0)::float8 AS avg_score,
    SUM(CASE WHEN status = 'confirmed' AND match_type = 'split' THEN 1 ELSE 0 END) AS split_matches
   FROM reconciliation_attempts WHERE org_id = ? AND substr(decided_at, 1, 10) BETWEEN ? AND ?`).get(actor.orgId, range.from, range.to) as {
    confirmed: number | null;
    rejected: number | null;
    reversed: number | null;
    avg_score: number;
    split_matches: number | null;
  };
  const duplicates = await db.prepare(`SELECT COUNT(*) AS count FROM import_rows WHERE org_id = ? AND status = 'duplicate'
     AND substr(created_at, 1, 10) BETWEEN ? AND ?`).get(actor.orgId, range.from, range.to) as { count: number };
  const byStatus = Object.fromEntries(status.map((r) => [r.status, r]));
  const total = status.reduce((acc, r) => acc + r.count, 0);
  return {
    range,
    total,
    matched: byStatus.matched ?? { status: "matched", count: 0, total_minor: 0 },
    unmatched: byStatus.unmatched ?? { status: "unmatched", count: 0, total_minor: 0 },
    excluded: byStatus.excluded ?? { status: "excluded", count: 0, total_minor: 0 },
    attempts: {
      confirmed: attempts.confirmed ?? 0,
      rejected: attempts.rejected ?? 0,
      reversed: attempts.reversed ?? 0,
      avgScore: Math.round(attempts.avg_score),
      splitMatches: attempts.split_matches ?? 0,
    },
    duplicateRows: duplicates.count,
    matchRate: total > 0 ? Math.round(((byStatus.matched?.count ?? 0) / total) * 100) : 0,
  };
}

export async function financialActivity(actor: ServiceActor, range: DateRange) {
  const db = getDb();
  const invoiced = await db.prepare(`SELECT substr(issue_date, 1, 7) AS period, SUM(total_minor) AS total, COUNT(*) AS count
   FROM invoices WHERE org_id = ? AND status = 'issued'
     AND issue_date BETWEEN ? AND ? GROUP BY period`).all(actor.orgId, range.from, range.to) as Array<{ period: string; total: number; count: number }>;
  const collected = await db.prepare(`SELECT substr(received_at, 1, 7) AS period, SUM(amount_minor) AS total, COUNT(*) AS count
   FROM payments WHERE org_id = ? AND status <> 'reversed'
     AND substr(received_at, 1, 10) BETWEEN ? AND ? GROUP BY period`).all(actor.orgId, range.from, range.to) as Array<{ period: string; total: number; count: number }>;
  const ledger = await db.prepare(`SELECT substr(entry_date, 1, 7) AS period, SUM(total_debit_minor) AS total, COUNT(*) AS count
   FROM journal_entries WHERE org_id = ? AND status = 'posted'
     AND entry_date BETWEEN ? AND ? GROUP BY period`).all(actor.orgId, range.from, range.to) as Array<{ period: string; total: number; count: number }>;
  const periods = monthsInRange(range);
  const invMap = new Map(invoiced.map((r) => [r.period, r]));
  const colMap = new Map(collected.map((r) => [r.period, r]));
  const ledgerMap = new Map(ledger.map((r) => [r.period, r]));
  return periods.map((period) => ({
    period,
    invoicedMinor: invMap.get(period)?.total ?? 0,
    invoiceCount: invMap.get(period)?.count ?? 0,
    collectedMinor: colMap.get(period)?.total ?? 0,
    paymentCount: colMap.get(period)?.count ?? 0,
    journalVolumeMinor: ledgerMap.get(period)?.total ?? 0,
    journalCount: ledgerMap.get(period)?.count ?? 0,
  }));
}

export async function dashboard(actor: ServiceActor) {
  const db = getDb();
  const today = todayIso();
  const currentRange: DateRange = { from: addDays(today, -29), to: today };
  const previousRange: DateRange = { from: addDays(today, -59), to: addDays(today, -30) };

  const org = await db.prepare("SELECT name, base_currency, settings_json, timezone FROM organizations WHERE id = ?").get(actor.orgId) as { name: string; base_currency: string; settings_json: string; timezone: string };

  const collected = await collectionsTotal(actor, currentRange);
  const previous = await collectionsTotal(actor, previousRange);
  const receivable = await db.prepare(`SELECT COALESCE(SUM(outstanding_minor), 0) AS total, COUNT(*) AS count
   FROM v_invoice_balances WHERE org_id = ? AND status = 'issued' AND outstanding_minor > 0`).get(actor.orgId) as { total: number; count: number };
  const overdue = await db.prepare(`SELECT COALESCE(SUM(outstanding_minor), 0) AS total, COUNT(*) AS count
   FROM v_invoice_balances WHERE org_id = ? AND status = 'issued'
     AND outstanding_minor > 0 AND due_date < ?`).get(actor.orgId, today) as { total: number; count: number };
  const unapplied = await db.prepare(`SELECT COALESCE(SUM(unallocated_minor), 0) AS total, COUNT(*) AS count
   FROM v_payment_balances WHERE org_id = ? AND status <> 'reversed' AND unallocated_minor > 0`).get(actor.orgId) as { total: number; count: number };
  const recon = await db.prepare(`SELECT
    SUM(CASE WHEN status = 'unmatched' THEN 1 ELSE 0 END) AS unmatched_count,
    COALESCE(SUM(CASE WHEN status = 'unmatched' THEN amount_minor ELSE 0 END), 0) AS unmatched_total,
    SUM(CASE WHEN status = 'matched' THEN 1 ELSE 0 END) AS matched_count,
    COUNT(*) AS total
   FROM statement_transactions WHERE org_id = ?`).get(actor.orgId) as {
    unmatched_count: number | null;
    unmatched_total: number;
    matched_count: number | null;
    total: number;
  };
  const exceptions = await db.prepare(`SELECT
    SUM(CASE WHEN status IN ('open','in_review') THEN 1 ELSE 0 END) AS open_count,
    SUM(CASE WHEN status IN ('open','in_review') AND severity IN ('high','critical') THEN 1 ELSE 0 END) AS urgent_count
   FROM exceptions WHERE org_id = ?`).get(actor.orgId) as { open_count: number | null; urgent_count: number | null };

  const series = await collectionsSeries(actor, currentRange);
  const recentPayments = await db.prepare(`SELECT p.id, p.received_at, p.reference, p.amount_minor, p.currency, p.status,
          pb.unallocated_minor, c.name AS customer_name
   FROM payments p JOIN v_payment_balances pb ON pb.id = p.id
   LEFT JOIN customers c ON c.id = p.customer_id
   WHERE p.org_id = ? ORDER BY p.received_at DESC, p.created_at DESC LIMIT 6`).all(actor.orgId) as Array<Record<string, unknown>>;
  const recentInvoices = await db.prepare(`SELECT b.id, b.number, b.issue_date, b.due_date, b.total_minor, b.paid_minor, b.outstanding_minor, b.status,
          c.name AS customer_name
   FROM v_invoice_balances b JOIN customers c ON c.id = b.customer_id
   WHERE b.org_id = ? ORDER BY b.issue_date DESC, b.number DESC LIMIT 6`).all(actor.orgId) as Array<Record<string, unknown>>;
  const openExceptions = await db.prepare(`SELECT e.id, e.type, e.severity, e.status, e.title, e.created_at
   FROM exceptions e WHERE e.org_id = ? AND e.status IN ('open','in_review')
   ORDER BY CASE e.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
            e.created_at DESC LIMIT 5`).all(actor.orgId) as Array<Record<string, unknown>>;
  const recentActivity = await db.prepare(`SELECT id, action, summary, actor_label, created_at FROM audit_events
   WHERE org_id = ? ORDER BY seq DESC LIMIT 8`).all(actor.orgId) as Array<Record<string, unknown>>;

  const priorDelta = previous.total > 0 ? Math.round(((collected.total - previous.total) / previous.total) * 100) : null;
  return {
    org: { ...org, settings: parseSettings(org.settings_json) },
    range: currentRange,
    metrics: {
      collectedMinor: collected.total,
      collectedCount: collected.count,
      previousCollectedMinor: previous.total,
      collectionsDeltaPct: priorDelta,
      outstandingMinor: receivable.total,
      openInvoices: receivable.count,
      overdueMinor: overdue.total,
      overdueCount: overdue.count,
      unappliedMinor: unapplied.total,
      unappliedCount: unapplied.count,
      unmatchedCount: recon.unmatched_count ?? 0,
      unmatchedValueMinor: recon.unmatched_total,
      matchRate: recon.total > 0 ? Math.round(((recon.matched_count ?? 0) / recon.total) * 100) : 0,
      openExceptions: exceptions.open_count ?? 0,
      urgentExceptions: exceptions.urgent_count ?? 0,
    },
    series: series.points,
    granularity: series.granularity,
    recentPayments,
    recentInvoices,
    openExceptions,
    recentActivity,
    aging: await agingReport(actor),
    trialBalance: await trialBalance(actor),
  };
}

export type ReportKey =
  | "collections"
  | "aging"
  | "overdue"
  | "reconciliation"
  | "unallocated"
  | "activity"
  | "payment-mix"
  | "trial-balance"
  | "customers";

export async function reportData(actor: ServiceActor, key: ReportKey, range: DateRange) {
  requireCapability(actor, "reports:read");
  if (key === "trial-balance" && !can(actor.role, "ledger:read")) {
    throw new AppError("forbidden", 403, "Your role does not permit the trial balance");
  }
  switch (key) {
    case "collections":
      return { key, range, series: await collectionsSeries(actor, range), total: await collectionsTotal(actor, range) };
    case "aging":
      return { key, range, buckets: await agingReport(actor) };
    case "overdue":
      return { key, range, rows: await overdueInvoices(actor, 200) };
    case "reconciliation":
      return { key, range, report: await reconciliationReport(actor, range) };
    case "unallocated":
      return { key, range, rows: await unallocatedReport(actor, 500) };
    case "activity":
      return { key, range, rows: await financialActivity(actor, range) };
    case "payment-mix":
      return { key, range, rows: paymentMethodDistribution(actor, range.from, range.to) };
    case "trial-balance":
      return { key, range, trial: await trialBalance(actor, range.to) };
    case "customers":
      return { key, range, rows: await customerBalances(actor, 100) };
    default:
      return { key, range };
  }
}
