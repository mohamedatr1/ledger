import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { can } from "@/lib/rbac";
import {
  agingReport,
  collectionsSeries,
  customerBalances,
  financialActivity,
  overdueInvoices,
  reconciliationReport,
  resolveRange,
  unallocatedReport,
} from "@/server/reports";
import { trialBalance } from "@/server/ledger";
import { paymentMethodDistribution } from "@/server/payments";
import { formatDate } from "@/lib/format";
import { BarChart, BarList, EmptyState, Money, PageHeader, StatusBadge, Tabs } from "@/components/ui";
import { PrintButton } from "@/components/PrintButton";
import { one, type SearchParams } from "@/lib/params";
import { AppError } from "@/lib/errors";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Reports" };
export const dynamic = "force-dynamic";

const REPORTS = [
  { key: "collections", label: "Collections" },
  { key: "aging", label: "AR aging" },
  { key: "overdue", label: "Overdue" },
  { key: "reconciliation", label: "Reconciliation" },
  { key: "unallocated", label: "Unapplied cash" },
  { key: "activity", label: "Activity" },
  { key: "payment-mix", label: "Payment mix" },
  { key: "trial-balance", label: "Trial balance" },
  { key: "customers", label: "Customer balances" },
] as const;

type ReportKey = (typeof REPORTS)[number]["key"];

export default async function ReportsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "reports:read")) {
    return <div className="page"><PageHeader title="Reports" /><div className="alert alert-error">Your role does not permit access to reports.</div></div>;
  }
  const sp = await searchParams;
  const keyParam = one(sp.report) ?? "collections";
  const key = (REPORTS.find((r) => r.key === keyParam)?.key ?? "collections") as ReportKey;
  const range = resolveRange(one(sp.from), one(sp.to));
  const currency = actor.baseCurrency;
  const canLedger = can(actor.role, "ledger:read");
  const visibleReports = REPORTS.filter((report) => report.key !== "trial-balance" || canLedger);
  const href = (target: ReportKey) => {
    const params = new URLSearchParams();
    params.set("report", target);
    params.set("from", range.from);
    params.set("to", range.to);
    return `/reports?${params.toString()}`;
  };

  let content: ReactNode = null;
  try {
    if (key === "trial-balance" && !canLedger) {
      throw new AppError("forbidden", 403, "Your role does not permit the trial balance");
    }
    if (key === "collections") {
      const series = await collectionsSeries(actor, range);
      const total = series.points.reduce((acc, p) => acc + p.total, 0);
      const count = series.points.reduce((acc, p) => acc + p.count, 0);
      content = (
        <div className="stack">
          <div className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Collections by {series.granularity}</h2>
                <div className="panel-note">Payments by received date, excluding reversed payments</div>
              </div>
              <span className="tag">{count} payments</span>
            </div>
            <div className="panel-body">
              <BarChart
                label="Collections"
                currency={currency}
                points={series.points.map((p) => ({ label: p.period.slice(5), value: p.total, caption: `${p.count} payments` }))}
              />
            </div>
          </div>
          <div className="table-wrap">
            <table className="data">
              <caption>{formatDate(range.from)} — {formatDate(range.to)} · all amounts {currency}</caption>
              <thead><tr><th>Period</th><th className="num">Payments</th><th className="num">Collected</th></tr></thead>
              <tbody>
                {series.points.filter((p) => p.total > 0 || p.count > 0).map((point) => (
                  <tr key={point.period}>
                    <td>{point.period}</td>
                    <td className="num">{point.count}</td>
                    <td className="num"><Money minor={point.total} currency={currency} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="table-total"><td>Total</td><td className="num">{count}</td><td className="num"><Money minor={total} currency={currency} /></td></tr></tfoot>
            </table>
          </div>
          <p className="small muted">
            Definition: gross payments whose received date falls inside the inclusive range, excluding payments in
            the reversed state. Refunds are not netted from collections; they appear against the payment.
          </p>
        </div>
      );
    } else if (key === "aging") {
      const buckets = await agingReport(actor);
      content = (
        <div className="grid-2">
          <div className="panel">
            <div className="panel-head"><h2 className="panel-title">Outstanding by age</h2><span className="panel-note">As of today</span></div>
            <div className="panel-body">
              <BarList currency={currency} rows={buckets.map((b) => ({ label: b.bucket, value: b.outstanding_minor, tone: b.bucket === "90+ days" ? "red" : b.bucket === "61–90 days" ? "amber" : undefined }))} />
            </div>
          </div>
          <div className="table-wrap">
            <table className="data">
              <caption>Issued invoices with an outstanding balance</caption>
              <thead><tr><th>Bucket</th><th className="num">Invoices</th><th className="num">Outstanding</th></tr></thead>
              <tbody>
                {buckets.map((b) => (
                  <tr key={b.bucket}><td>{b.bucket}</td><td className="num">{b.invoice_count}</td><td className="num"><Money minor={b.outstanding_minor} currency={currency} /></td></tr>
                ))}
              </tbody>
              <tfoot><tr className="table-total"><td>Total</td><td className="num">{buckets.reduce((a, b) => a + b.invoice_count, 0)}</td><td className="num"><Money minor={buckets.reduce((a, b) => a + b.outstanding_minor, 0)} currency={currency} /></td></tr></tfoot>
            </table>
          </div>
        </div>
      );
    } else if (key === "overdue") {
      const rows = overdueInvoices(actor, 200) as unknown as Array<{
        id: string; number: string; customer_id: string; customer_name: string; due_date: string;
        days_overdue: number; outstanding_minor: number; total_minor: number; currency: string;
      }>;
      content = rows.length === 0 ? (
        <EmptyState title="No overdue invoices" text="Every open invoice is inside its payment terms." mark="✓" />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption>Overdue invoices, oldest first · current balances</caption>
            <thead><tr><th>Invoice</th><th>Customer</th><th>Due</th><th className="num">Days overdue</th><th className="num">Outstanding</th><th /></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td><Link className="cell-title" href={`/invoices/${row.id}`}>{row.number}</Link></td>
                  <td><Link href={`/customers/${row.customer_id}`}>{row.customer_name}</Link></td>
                  <td>{formatDate(row.due_date)}</td>
                  <td className="num" style={{ color: "var(--danger)" }}>{row.days_overdue}</td>
                  <td className="num"><Money minor={row.outstanding_minor} currency={row.currency} /></td>
                  <td className="actions"><Link className="btn btn-sm" href={`/invoices/${row.id}`}>Open</Link></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="table-total"><td colSpan={4}>Total overdue</td><td className="num"><Money minor={rows.reduce((a, r) => a + r.outstanding_minor, 0)} currency={currency} /></td><td /></tr></tfoot>
          </table>
        </div>
      );
    } else if (key === "reconciliation") {
      const report = await reconciliationReport(actor, range);
      content = (
        <div className="stack">
          <div className="grid-4">
            <div className="stat"><div className="stat-label">Matched</div><div className="stat-value">{report.matched.count}</div><div className="stat-foot"><Money minor={report.matched.total_minor} currency={currency} /></div></div>
            <div className="stat"><div className="stat-label">Unmatched</div><div className="stat-value">{report.unmatched.count}</div><div className="stat-foot"><Money minor={report.unmatched.total_minor} currency={currency} /></div></div>
            <div className="stat"><div className="stat-label">Match rate</div><div className="stat-value">{report.matchRate}%</div><div className="stat-foot">of {report.total} transactions</div></div>
            <div className="stat"><div className="stat-label">Decisions</div><div className="stat-value">{report.attempts.confirmed}</div><div className="stat-foot">{report.attempts.rejected} rejected · {report.attempts.reversed} undone</div></div>
          </div>
          <div className="panel">
            <div className="panel-head"><h2 className="panel-title">Confirmed reconciliation quality</h2></div>
            <div className="panel-body">
              <div className="grid-3">
                <div><div className="stat-label">Average score</div><div className="serif" style={{ fontSize: 28 }}>{report.attempts.avgScore}</div><div className="tiny faint">out of 100</div></div>
                <div><div className="stat-label">Split matches</div><div className="serif" style={{ fontSize: 28 }}>{report.attempts.splitMatches}</div><div className="tiny faint">human-confirmed compositions</div></div>
                <div><div className="stat-label">Duplicate rows</div><div className="serif" style={{ fontSize: 28 }}>{report.duplicateRows}</div><div className="tiny faint">skipped during import</div></div>
              </div>
              <div className="callout" style={{ marginTop: 14 }}>
                A high score reflects evidence alignment, not certainty. Every confirmation is recorded with its
                explanation and the user who made the decision.
              </div>
            </div>
          </div>
        </div>
      );
    } else if (key === "unallocated") {
      const rows = (await unallocatedReport(actor, 500)) as Array<Record<string, unknown>>;
      content = rows.length === 0 ? (
        <EmptyState title="No unapplied cash" text="Every recorded payment has been allocated or refunded." mark="✓" />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption>Payments with unapplied funds · current balances</caption>
            <thead><tr><th>Received</th><th>Customer</th><th>Reference</th><th>Source</th><th className="num">Payment</th><th className="num">Unapplied</th><th /></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={String(row.id)}>
                  <td>{formatDate(String(row.received_at))}</td>
                  <td>{row.customer_name ? String(row.customer_name) : <span className="faint">Unassigned</span>}</td>
                  <td className="mono">{row.reference ? String(row.reference) : "—"}</td>
                  <td className="small">{String(row.source).replace(/_/g, " ")}</td>
                  <td className="num"><Money minor={Number(row.amount_minor)} currency={String(row.currency)} /></td>
                  <td className="num strong"><Money minor={Number(row.unallocated_minor)} currency={String(row.currency)} /></td>
                  <td className="actions"><Link className="btn btn-sm" href={`/payments/${String(row.id)}`}>Open</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    } else if (key === "activity") {
      const rows = await financialActivity(actor, range);
      content = (
        <div className="stack">
          <div className="table-wrap">
            <table className="data">
              <caption>Monthly operational and ledger activity · {formatDate(range.from)} — {formatDate(range.to)}</caption>
              <thead><tr><th>Period</th><th className="num">Invoiced</th><th className="num">Invoices</th><th className="num">Collected</th><th className="num">Payments</th><th className="num">Journal volume</th><th className="num">Journals</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.period}>
                    <td>{row.period}</td>
                    <td className="num"><Money minor={row.invoicedMinor} currency={currency} /></td>
                    <td className="num">{row.invoiceCount}</td>
                    <td className="num"><Money minor={row.collectedMinor} currency={currency} /></td>
                    <td className="num">{row.paymentCount}</td>
                    <td className="num"><Money minor={row.journalVolumeMinor} currency={currency} /></td>
                    <td className="num">{row.journalCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">
            Journal volume is the sum of debits on posted journals (each journal balances, so it equals credits).
            Invoiced totals use issue date; collections use received date.
          </p>
        </div>
      );
    } else if (key === "payment-mix") {
      const rows = await paymentMethodDistribution(actor, range.from, range.to);
      const total = rows.reduce((acc, row) => acc + row.amount_minor, 0);
      content = (
        <div className="stack">
          <div className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Payment method distribution</h2>
              <span className="panel-note">Payments by received date, excluding reversed</span>
            </div>
            <div className="panel-body">
              <BarList currency={currency} rows={rows.map((row) => ({ label: row.method.replace(/_/g, " "), value: row.amount_minor }))} />
            </div>
          </div>
          <div className="table-wrap">
            <table className="data">
              <caption>{formatDate(range.from)} ? {formatDate(range.to)} ? all amounts {currency}</caption>
              <thead><tr><th>Method</th><th className="num">Payments</th><th className="num">Amount</th><th className="num">Share</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.method}>
                    <td>{row.method.replace(/_/g, " ")}</td>
                    <td className="num">{row.count}</td>
                    <td className="num"><Money minor={row.amount_minor} currency={currency} /></td>
                    <td className="num">{total > 0 ? Math.round((row.amount_minor / total) * 100) : 0}%</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="table-total"><td>Total</td><td className="num">{rows.reduce((a, b) => a + b.count, 0)}</td><td className="num"><Money minor={total} currency={currency} /></td><td className="num">100%</td></tr></tfoot>
            </table>
          </div>
          <p className="small muted">Payments are attributed to the method recorded at receipt. Reversals are excluded; refunds are not netted from the gross method total.</p>
        </div>
      );
    } else if (key === "trial-balance") {
      const trial = await trialBalance(actor, range.to);
      content = (
        <div className="stack">
          <div className="flex spread" style={{ display: "flex" }}>
            <span className="small muted">As of {formatDate(range.to)}</span>
            <StatusBadge status={trial.balanced ? "matched" : "critical"} label={trial.balanced ? "debits equal credits" : "out of balance"} />
          </div>
          <div className="table-wrap">
            <table className="data">
              <caption>Trial balance from posted journal lines only · amounts {currency}</caption>
              <thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="num">Debits</th><th className="num">Credits</th><th className="num">Balance</th></tr></thead>
              <tbody>
                {trial.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="mono">{row.code}</td>
                    <td>{row.name}</td>
                    <td className="small faint">{row.type}</td>
                    <td className="num"><Money minor={row.debit_minor} currency={currency} /></td>
                    <td className="num"><Money minor={row.credit_minor} currency={currency} /></td>
                    <td className="num strong"><Money minor={row.display_balance_minor} currency={currency} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="table-total"><td colSpan={3}>Totals</td><td className="num"><Money minor={trial.totalDebit} currency={currency} /></td><td className="num"><Money minor={trial.totalCredit} currency={currency} /></td><td /></tr>
              </tfoot>
            </table>
          </div>
          <p className="small muted">
            Balance column is presented on each account&apos;s normal side. Negative values indicate a contra balance.
            This report includes reversal entries; reversed pairs net to zero.
          </p>
        </div>
      );
    } else if (key === "customers") {
      const rows = await customerBalances(actor, 100);
      content = rows.length === 0 ? (
        <EmptyState title="No outstanding customer balances" text="All issued invoices are settled." mark="✓" />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption>Top customer balances · current</caption>
            <thead><tr><th>Customer</th><th className="num">Open invoices</th><th className="num">Outstanding</th><th className="num">Overdue</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td><Link className="cell-title" href={`/customers/${row.id}`}>{row.name}</Link></td>
                  <td className="num">{row.open_invoices}</td>
                  <td className="num"><Money minor={row.outstanding_minor} currency={currency} /></td>
                  <td className="num" style={{ color: row.overdue_minor > 0 ? "var(--danger)" : undefined }}>
                    {row.overdue_minor > 0 ? <Money minor={row.overdue_minor} currency={currency} /> : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
  } catch (err) {
    if (err instanceof AppError) {
      content = <div className="alert alert-error">{err.message}</div>;
    } else {
      throw err;
    }
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow="Governance"
        title="Reports"
        description="Every report is computed from persisted records. Time boundaries are inclusive calendar dates (UTC). Current-balance reports are labelled as such."
        actions={<PrintButton />}
      />
      <Tabs
        label="Report"
        items={visibleReports.map((report) => ({ href: href(report.key), label: report.label, active: key === report.key }))}
      />
      <form className="filters no-print" method="get" action="/reports">
        <input type="hidden" name="report" value={key} />
        <div className="field">
          <label htmlFor="from">From</label>
          <input id="from" className="input" type="date" name="from" defaultValue={range.from} />
        </div>
        <div className="field">
          <label htmlFor="to">To</label>
          <input id="to" className="input" type="date" name="to" defaultValue={range.to} />
        </div>
        <button className="btn" type="submit">Apply range</button>
        <span className="hint">Applies to collections, reconciliation, activity and trial balance as-of.</span>
      </form>
      {content}
      <p className="tiny faint" style={{ marginTop: 18 }}>
        Generated from the live database · {actor.orgName} · all values above are persisted records.
      </p>
    </div>
  );
}
