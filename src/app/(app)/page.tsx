import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { dashboard } from "@/server/reports";
import { can } from "@/lib/rbac";
import { formatDate, relativeDays } from "@/lib/format";
import { formatMinor } from "@/lib/money";
import { BarChart, BarList, EmptyState, Money, PageHeader, Stat, StatusBadge } from "@/components/ui";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

interface PaymentSummary {
  id: string;
  received_at: string;
  reference: string | null;
  amount_minor: number;
  currency: string;
  status: string;
  unallocated_minor: number;
  customer_name: string | null;
}
interface InvoiceSummary {
  id: string;
  number: string;
  issue_date: string;
  due_date: string;
  total_minor: number;
  paid_minor: number;
  outstanding_minor: number;
  status: string;
  customer_name: string;
}
interface ExceptionSummary {
  id: string;
  type: string;
  severity: string;
  status: string;
  title: string;
  created_at: string;
}
interface ActivitySummary {
  id: string;
  action: string;
  summary: string;
  actor_label: string;
  created_at: string;
}

export default async function OverviewPage() {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  const data = await dashboard(actor);
  const currency = actor.baseCurrency;
  const today = new Date().toISOString().slice(0, 10);
  const payments = data.recentPayments as unknown as PaymentSummary[];
  const invoices = data.recentInvoices as unknown as InvoiceSummary[];
  const exceptions = data.openExceptions as unknown as ExceptionSummary[];
  const activity = data.recentActivity as unknown as ActivitySummary[];
  const canLedger = can(actor.role, "ledger:read");
  const canAudit = can(actor.role, "audit:read");
  const overduePct =
    data.metrics.outstandingMinor > 0
      ? Math.round((data.metrics.overdueMinor / data.metrics.outstandingMinor) * 100)
      : 0;

  return (
    <div className="page dashboard">
      <PageHeader
        eyebrow="Overview"
        title="The state of the books"
        description={
          <>
            Position as of {formatDate(today)}. Collections cover {formatDate(data.range.from)} to{" "}
            {formatDate(data.range.to)}; balances are current. Every figure is computed from persisted
            invoices, payments and posted journals.
          </>
        }
        actions={
          <>
            {can(actor.role, "payments:write") ? (
              <Link className="btn" href="/payments/new">Record payment</Link>
            ) : null}
            {can(actor.role, "invoices:write") ? (
              <Link className="btn" href="/invoices/new">New invoice</Link>
            ) : null}
            <Link className="btn btn-primary" href="/reconciliation">Review reconciliation</Link>
          </>
        }
      />

      <div className="stat-grid">
        <Stat
          label="Collected · last 30 days"
          value={<Money minor={data.metrics.collectedMinor} currency={currency} />}
          foot={
            <>
              {data.metrics.collectedCount} payment{data.metrics.collectedCount === 1 ? "" : "s"}
              {data.metrics.collectionsDeltaPct !== null ? (
                <>
                  {" "}·{" "}
                  <span className={data.metrics.collectionsDeltaPct >= 0 ? "delta-up" : "delta-down"}>
                    {data.metrics.collectionsDeltaPct >= 0 ? "▲" : "▼"} {Math.abs(data.metrics.collectionsDeltaPct)}%
                  </span>{" "}
                  vs prior 30 days
                </>
              ) : (
                <> · no prior-period baseline</>
              )}
            </>
          }
        />
        <Stat
          label="Outstanding receivables"
          value={<Money minor={data.metrics.outstandingMinor} currency={currency} />}
          foot={<>{data.metrics.openInvoices} open invoice{data.metrics.openInvoices === 1 ? "" : "s"}</>}
        />
        <Stat
          label="Overdue"
          value={<Money minor={data.metrics.overdueMinor} currency={currency} />}
          tone={data.metrics.overdueMinor > 0 ? "negative" : undefined}
          foot={<>{data.metrics.overdueCount} invoice{data.metrics.overdueCount === 1 ? "" : "s"} · {overduePct}% of receivables</>}
        />
        <Stat
          label="Unapplied cash"
          value={<Money minor={data.metrics.unappliedMinor} currency={currency} />}
          foot={<>{data.metrics.unappliedCount} payment{data.metrics.unappliedCount === 1 ? "" : "s"} awaiting allocation</>}
        />
      </div>

      <div className="grid-2">
        <section className="panel" aria-labelledby="collections-title">
          <div className="panel-head">
            <div>
              <h2 className="panel-title" id="collections-title">Collections</h2>
              <div className="panel-note text-secondary">Payments recorded, excluding reversed payments</div>
            </div>
            <Link className="btn btn-sm btn-ghost" href="/reports?report=collections">Open report</Link>
          </div>
          <div className="panel-body">
            <BarChart
              label="Collections by period"
              currency={currency}
              points={data.series.map((point) => ({
                label: point.period.slice(5),
                value: point.total,
                caption: `${point.count} payments`,
              }))}
            />
          </div>
          <div className="panel-foot">
            <span>{formatDate(data.range.from)} — {formatDate(data.range.to)}</span>
            <span>
              Total{" "}
              <strong className="tabular">
                {formatMinor(data.series.reduce((acc, p) => acc + p.total, 0), currency)} {currency}
              </strong>
            </span>
          </div>
        </section>

        <section className="panel" aria-labelledby="recon-title">
          <div className="panel-head">
            <h2 className="panel-title" id="recon-title">Reconciliation health</h2>
            <StatusBadge
              status={data.metrics.matchRate >= 80 ? "matched" : data.metrics.matchRate >= 50 ? "open" : "overdue"}
              label={`${data.metrics.matchRate}% matched`}
            />
          </div>
          <div className="panel-body">
            <div className="meter" role="img" aria-label={`${data.metrics.matchRate}% of statement transactions matched`}>
              <span style={{ width: `${data.metrics.matchRate}%` }} />
            </div>
            <div className="grid-2" style={{ gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 16 }}>
              <div>
                <div className="stat-label">Unmatched</div>
                <div className="serif text-primary" style={{ fontSize: 26, marginTop: 4 }}>{data.metrics.unmatchedCount}</div>
                <div className="text-secondary">transactions</div>
              </div>
              <div>
                <div className="stat-label">Unmatched value</div>
                <div className="serif text-primary" style={{ fontSize: 26, marginTop: 4 }}>
                  <Money minor={data.metrics.unmatchedValueMinor} currency={currency} />
                </div>
                <div className="text-secondary">statement amount</div>
              </div>
            </div>
            <div className="divider" />
            <div className="spread">
              <div>
                <div className="stat-label">Open exceptions</div>
                <div className="row" style={{ marginTop: 4 }}>
                  <span className="serif text-primary" style={{ fontSize: 26 }}>{data.metrics.openExceptions}</span>
                  {data.metrics.urgentExceptions > 0 ? (
                    <span className="badge badge-red">{data.metrics.urgentExceptions} high risk</span>
                  ) : (
                    <span className="badge badge-green">no high-risk items</span>
                  )}
                </div>
              </div>
              <Link className="btn btn-sm" href="/exceptions">Work queue</Link>
            </div>
            <div className="callout info" style={{ marginTop: 16 }}>
              Match scores explain evidence, they are not proof. Confirmation is always a human decision
              unless the organization explicitly enables the auto-reconciliation policy.
            </div>
          </div>
        </section>
      </div>

      <div className="grid-2" style={{ marginTop: 16 }}>
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Recent payments</h2>
            <Link className="btn btn-sm btn-ghost" href="/payments">All payments</Link>
          </div>
          <div className="panel-body flush">
            {payments.length === 0 ? (
              <EmptyState title="No payments recorded" text="Record the first customer payment to begin reconciliation." />
            ) : (
              <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                <table className="data">
                  <caption className="visually-hidden">Six most recent payments</caption>
                  <thead>
                    <tr>
                      <th>Received</th>
                      <th>Customer / reference</th>
                      <th className="num">Amount</th>
                      <th className="num">Unapplied</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((payment) => (
                      <tr key={payment.id}>
                        <td className="nowrap"><Link href={`/payments/${payment.id}`}>{formatDate(payment.received_at)}</Link></td>
                        <td>
                          <div className="cell-title text-primary">{payment.customer_name ?? "Unassigned"}</div>
                          <div className="cell-sub mono text-secondary">{payment.reference ?? payment.id.slice(-8)}</div>
                        </td>
                        <td className="num"><Money minor={payment.amount_minor} currency={payment.currency} /></td>
                        <td className="num"><Money minor={payment.unallocated_minor} currency={payment.currency} /></td>
                        <td><StatusBadge status={payment.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Recent invoices</h2>
            <Link className="btn btn-sm btn-ghost" href="/invoices">All invoices</Link>
          </div>
          <div className="panel-body flush">
            {invoices.length === 0 ? (
              <EmptyState title="No invoices yet" text="Issue an invoice to start tracking a receivable." />
            ) : (
              <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                <table className="data">
                  <caption className="visually-hidden">Six most recent invoices</caption>
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Due</th>
                      <th className="num">Outstanding</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.map((invoice) => {
                      const display =
                        invoice.status === "issued"
                          ? invoice.outstanding_minor <= 0
                            ? invoice.paid_minor < invoice.total_minor
                              ? "credited"
                              : "paid"
                            : invoice.due_date < today
                              ? "overdue"
                              : "open"
                          : invoice.status;
                      return (
                        <tr key={invoice.id}>
                          <td>
                            <Link href={`/invoices/${invoice.id}`} className="cell-title text-primary">{invoice.number}</Link>
                            <div className="cell-sub text-secondary">{invoice.customer_name}</div>
                          </td>
                          <td className="nowrap">
                            {formatDate(invoice.due_date)}
                            <div className="cell-sub text-secondary">{relativeDays(invoice.due_date, today)}</div>
                          </td>
                          <td className="num"><Money minor={invoice.outstanding_minor} currency={currency} /></td>
                          <td><StatusBadge status={display} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>

      <div className="grid-2" style={{ marginTop: 16 }}>
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Aging and ledger control</h2>
            <Link className="btn btn-sm btn-ghost" href="/reports?report=aging">Aging report</Link>
          </div>
          <div className="panel-body">
            <BarList
              currency={currency}
              rows={data.aging.map((bucket) => ({
                label: bucket.bucket,
                value: bucket.outstanding_minor,
                tone: bucket.bucket === "90+ days" ? "red" : bucket.bucket === "61–90 days" ? "amber" : undefined,
              }))}
            />
            <div className="divider" />
            <div className="spread">
              <span className="text-secondary">Trial balance · all posted journals</span>
              <span className="row" style={{ gap: 10 }}>
                <span className="text-secondary tabular">Dr {formatMinor(data.trialBalance.totalDebit, currency)}</span>
                <span className="text-secondary tabular">Cr {formatMinor(data.trialBalance.totalCredit, currency)}</span>
                <StatusBadge status={data.trialBalance.balanced ? "matched" : "critical"} label={data.trialBalance.balanced ? "balanced" : "out of balance"} />
              </span>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Attention required</h2>
            <Link className="btn btn-sm btn-ghost" href="/exceptions">All exceptions</Link>
          </div>
          <div className="panel-body flush">
            {exceptions.length === 0 ? (
              <div className="table-empty">No open exceptions. The reconciliation queue is the next place to look.</div>
            ) : (
              <div className="timeline" style={{ padding: "6px 17px 12px" }}>
                {exceptions.map((exception) => (
                  <div className="timeline-item" key={exception.id}>
                    <span className={`timeline-dot ${exception.severity === "critical" || exception.severity === "high" ? "accent" : ""}`} />
                    <div className="timeline-body">
                      <div className="spread">
                        <Link href={`/exceptions/${exception.id}`} className="text-primary">{exception.title}</Link>
                        <span className={`badge ${exception.severity === "critical" ? "badge-red" : exception.severity === "high" ? "badge-amber" : "badge-gray"}`}>
                          {exception.severity}
                        </span>
                      </div>
                      <div className="timeline-time text-secondary">
                        {exception.type.replace(/_/g, " ")} · opened {relativeDays(exception.created_at.slice(0, 10), today)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {canAudit ? (
      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head">
          <h2 className="panel-title">Latest activity</h2>
          <Link className="btn btn-sm btn-ghost" href="/audit">Audit history</Link>
        </div>
        <div className="panel-body">
          <div className="timeline">
            {activity.map((event) => (
              <div className="timeline-item" key={event.id}>
                <span className="timeline-dot ok" />
                <div className="timeline-body">
                  <div className="spread">
                    <span className="text-primary">{event.summary}</span>
                    <span className="text-secondary">{event.action}</span>
                  </div>
                  <div className="timeline-time text-secondary">
                    {event.actor_label} · {formatDate(event.created_at)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
      ) : null}
    </div>
  );
}
