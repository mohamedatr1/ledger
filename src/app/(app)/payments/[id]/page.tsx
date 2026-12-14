import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { getPayment, openInvoicesForCustomer } from "@/server/payments";
import { can } from "@/lib/rbac";
import { formatDate, formatDateTime } from "@/lib/format";
import { ApiForm } from "@/components/ApiForm";
import { PaymentAllocationForm } from "@/components/PaymentAllocationForm";
import { PromptActionButton } from "@/components/PromptActionButton";
import { KeyValue, Money, PageHeader, StatusBadge } from "@/components/ui";

export const metadata: Metadata = { title: "Payment" };
export const dynamic = "force-dynamic";

interface AllocationRow {
  id: string;
  invoice_id: string;
  invoice_number: string;
  amount_minor: number;
  created_at: string;
  reversed_at: string | null;
  reversal_reason: string | null;
}
interface RefundRow {
  id: string;
  amount_minor: number;
  reason: string;
  created_at: string;
  created_by_name: string;
}
interface ReconRow {
  id: string;
  statement_transaction_id: string;
  txn_date: string;
  description: string;
  statement_amount_minor: number;
  score: number;
  status: string;
  match_type: string;
  amount_minor: number;
}
interface JournalRow {
  id: string;
  number: number;
  entry_date: string;
  memo: string;
  status: string;
  reversal_of: string | null;
  reversed_by_journal_id: string | null;
}

export default async function PaymentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  const { id } = await params;
  let data;
  try {
    data = await getPayment(actor, id);
  } catch {
    notFound();
  }
  const payment = data.payment;
  const allocations = data.allocations as unknown as AllocationRow[];
  const refunds = data.refunds as unknown as RefundRow[];
  const reconciliations = data.reconciliations as unknown as ReconRow[];
  const journals = data.journals as unknown as JournalRow[];
  const invoices = payment.customer_id ? await openInvoicesForCustomer(actor, payment.customer_id) : [];
  const currency = payment.currency;
  const writable = can(actor.role, "payments:write");
  const hasConfirmedReconciliation = reconciliations.some((r) => r.status === "confirmed");
  const activeAllocations = allocations.filter((a) => !a.reversed_at);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Cash operations / Payment"
        title={payment.reference ?? `Payment ${payment.id.slice(-8)}`}
        description={
          <>
            {payment.customer_name ?? "Unassigned customer"} · received {formatDate(payment.received_at)} ·{" "}
            <StatusBadge status={payment.status} />
          </>
        }
        actions={
          <>
            <Link className="btn btn-ghost" href="/payments">Back to payments</Link>
            {payment.customer_id ? <Link className="btn" href={`/customers/${payment.customer_id}`}>Customer account</Link> : null}
          </>
        }
      />

      <div className="split">
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Allocations</h2>
              <span className="panel-note">Applied to invoices</span>
            </div>
            <div className="panel-body flush">
              {allocations.length === 0 ? (
                <div className="table-empty">No invoice applications. The full payment remains unapplied.</div>
              ) : (
                <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                  <table className="data">
                    <thead>
                      <tr><th>Applied</th><th>Invoice</th><th className="num">Amount</th><th>State</th><th className="actions">Action</th></tr>
                    </thead>
                    <tbody>
                      {allocations.map((allocation) => (
                        <tr key={allocation.id}>
                          <td className="nowrap">{formatDate(allocation.created_at)}</td>
                          <td><Link href={`/invoices/${allocation.invoice_id}`} className="cell-title">{allocation.invoice_number}</Link></td>
                          <td className="num"><Money minor={allocation.amount_minor} currency={currency} /></td>
                          <td>{allocation.reversed_at ? <StatusBadge status="reversed" /> : <StatusBadge status="active" label="active" />}</td>
                          <td className="actions">
                            {!allocation.reversed_at && writable ? (
                              <PromptActionButton
                                endpoint={`/api/v1/allocations/${allocation.id}/reverse`}
                                label="Reverse"
                                promptLabel="Reason for reversing this allocation"
                                confirmMessage="Reverse the allocation and post the correcting journal?"
                                variant="danger"
                              />
                            ) : null}
                          </td>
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
              <h2 className="panel-title">Reconciliation evidence</h2>
              <span className="panel-note">Bank statement matches referencing this payment</span>
            </div>
            <div className="panel-body flush">
              {reconciliations.length === 0 ? (
                <div className="table-empty">No bank statement transaction has been matched to this payment.</div>
              ) : (
                <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                  <table className="data">
                    <thead>
                      <tr><th>Statement date</th><th>Description</th><th className="num">Statement amount</th><th className="num">Score</th><th>State</th></tr>
                    </thead>
                    <tbody>
                      {reconciliations.map((recon) => (
                        <tr key={recon.id}>
                          <td><Link href={`/reconciliation?txn=${recon.statement_transaction_id}`}>{formatDate(recon.txn_date)}</Link></td>
                          <td>{recon.description}</td>
                          <td className="num"><Money minor={recon.statement_amount_minor} currency={currency} /></td>
                          <td className="num">{recon.score}</td>
                          <td><StatusBadge status={recon.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Refunds</h2></div>
            <div className="panel-body flush">
              {refunds.length === 0 ? (
                <div className="table-empty">No refunds recorded against this payment.</div>
              ) : (
                <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                  <table className="data">
                    <thead><tr><th>Date</th><th>Reason</th><th>By</th><th className="num">Amount</th></tr></thead>
                    <tbody>
                      {refunds.map((refund) => (
                        <tr key={refund.id}>
                          <td>{formatDate(refund.created_at)}</td>
                          <td>{refund.reason}</td>
                          <td className="small">{refund.created_by_name}</td>
                          <td className="num"><Money minor={refund.amount_minor} currency={currency} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Ledger trace</h2></div>
            <div className="panel-body flush">
              <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                <table className="data">
                  <thead><tr><th>Journal</th><th>Date</th><th>Memo</th><th>State</th></tr></thead>
                  <tbody>
                    {journals.map((journal) => (
                      <tr key={journal.id}>
                        <td className="mono">JE-{String(journal.number).padStart(6, "0")}</td>
                        <td className="nowrap">{formatDate(journal.entry_date)}</td>
                        <td>{journal.memo}{journal.reversal_of ? <div className="cell-sub">Reversal entry</div> : null}</td>
                        <td>{journal.reversed_by_journal_id ? <StatusBadge status="reversed" label="reversed" /> : <StatusBadge status={journal.status} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>

        <div className="stack">
          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Funds</h2></div>
            <div className="panel-body">
              <div className="stat-label">Payment amount</div>
              <div className="amount-hero"><Money minor={payment.amount_minor} currency={currency} /></div>
              <div className="divider" />
              <dl className="dl">
                <dt>Allocated</dt><dd className="num"><Money minor={payment.allocated_minor} currency={currency} /></dd>
                <dt>Refunded</dt><dd className="num"><Money minor={payment.refunded_minor} currency={currency} /></dd>
                <dt>Unapplied</dt><dd className="num strong"><Money minor={payment.unallocated_minor} currency={currency} /></dd>
                <dt>Reconciled</dt>
                <dd className="num"><Money minor={reconciliations.filter((r) => r.status === "confirmed").reduce((acc, r) => acc + r.amount_minor, 0)} currency={currency} /></dd>
              </dl>
              {payment.status === "reversed" ? (
                <div className="alert alert-error" style={{ marginTop: 12 }}>
                  This payment has been reversed. Reversal journals offset the original receipt and all allocations.
                </div>
              ) : null}
            </div>
          </section>

          {writable && payment.status !== "reversed" && payment.unallocated_minor > 0 && payment.customer_id ? (
            <section className="panel">
              <div className="panel-head"><h2 className="panel-title">Apply to an invoice</h2></div>
              <div className="panel-body">
                <PaymentAllocationForm
                  paymentId={payment.id}
                  currency={currency}
                  availableMinor={payment.unallocated_minor}
                  invoices={invoices}
                />
              </div>
            </section>
          ) : null}

          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Details</h2></div>
            <div className="panel-body">
              <KeyValue
                rows={[
                  { k: "Customer", v: payment.customer_id ? <Link href={`/customers/${payment.customer_id}`}>{payment.customer_name}</Link> : "Unassigned" },
                  { k: "Method", v: payment.method.replace(/_/g, " ") },
                  { k: "Source", v: payment.source.replace(/_/g, " ") },
                  { k: "Provider", v: payment.provider },
                  { k: "External id", v: <span className="mono tiny">{payment.external_id ?? "—"}</span> },
                  { k: "Reference", v: payment.reference ?? "—" },
                  { k: "Received", v: formatDate(payment.received_at) },
                  { k: "Recorded", v: formatDateTime(payment.created_at) },
                  { k: "Recorded by", v: payment.created_by_name },
                  { k: "Currency", v: payment.currency },
                  { k: "Notes", v: payment.notes ?? "—" },
                ]}
              />
            </div>
          </section>

          {writable && payment.status !== "reversed" ? (
            <section className="panel">
              <div className="panel-head"><h2 className="panel-title">Refund or reverse</h2></div>
              <div className="panel-body">
                {payment.unallocated_minor > 0 ? (
                  <>
                    <h3 className="form-section-label" style={{ marginTop: 0 }}>Refund unapplied funds</h3>
                    <ApiForm
                      endpoint={`/api/v1/payments/${payment.id}/refund`}
                      submitLabel="Refund"
                      submitVariant="default"
                      successMessage="Refund recorded."
                      confirmMessage="Record this refund and post the ledger entry?"
                      className="compact-form"
                    >
                      <div className="form-grid">
                        <div className="field">
                          <label htmlFor="refund-amount">Amount ({currency})</label>
                          <input id="refund-amount" name="amount" inputMode="decimal" required placeholder="0.00" />
                        </div>
                        <div className="field">
                          <label htmlFor="refund-reason">Reason</label>
                          <input id="refund-reason" name="reason" required minLength={3} placeholder="Overpayment returned" />
                        </div>
                      </div>
                    </ApiForm>
                    <div className="divider" />
                  </>
                ) : null}
                <h3 className="form-section-label" style={{ marginTop: 0 }}>Reverse payment</h3>
                <p className="small muted" style={{ marginBottom: 10 }}>
                  Posts offsetting journals for the receipt and every active allocation. Requires no refunds and no
                  confirmed bank reconciliation.
                </p>
                {hasConfirmedReconciliation ? (
                  <div className="alert alert-warning">Unreconcile this payment before reversing it.</div>
                ) : null}
                <ApiForm
                  endpoint={`/api/v1/payments/${payment.id}/reverse`}
                  submitLabel="Reverse payment"
                  submitVariant="danger"
                  confirmMessage="Reverse this payment? The receipt and all active allocations will be offset by new reversal journals."
                  successMessage="Payment reversed."
                  disabled={hasConfirmedReconciliation || activeAllocations.length > 0 && false}
                >
                  <div className="field">
                    <label htmlFor="reverse-reason">Reversal reason</label>
                    <textarea id="reverse-reason" name="reason" required minLength={3} placeholder="e.g. returned cheque, duplicate entry, chargeback" />
                  </div>
                </ApiForm>
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
