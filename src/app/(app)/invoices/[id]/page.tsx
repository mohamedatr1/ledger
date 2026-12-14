import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { getInvoice } from "@/server/invoices";
import { unappliedPaymentsForCustomer } from "@/server/payments";
import { can } from "@/lib/rbac";
import { formatDate } from "@/lib/format";
import { ApiForm } from "@/components/ApiForm";
import { ActionButton } from "@/components/ActionButton";
import { InvoiceAllocationForm } from "@/components/InvoiceAllocationForm";
import { PromptActionButton } from "@/components/PromptActionButton";
import { KeyValue, Money, PageHeader, StatusBadge } from "@/components/ui";

export const metadata: Metadata = { title: "Invoice" };
export const dynamic = "force-dynamic";

interface LineRow {
  id: string;
  description: string;
  quantity: number;
  unit_price_minor: number;
  amount_minor: number;
}
interface AllocationRow {
  id: string;
  amount_minor: number;
  created_at: string;
  payment_id: string;
  payment_reference: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
}
interface AdjustmentRow {
  id: string;
  amount_minor: number;
  reason: string;
  created_at: string;
  reversed_at: string | null;
  reversal_reason: string | null;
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

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  const { id } = await params;
  let data;
  try {
    data = await getInvoice(actor, id);
  } catch {
    notFound();
  }
  const invoice = data.invoice;
  const lines = data.lines as unknown as LineRow[];
  const allocations = data.allocations as unknown as AllocationRow[];
  const adjustments = data.adjustments as unknown as AdjustmentRow[];
  const journals = data.journals as unknown as JournalRow[];
  const payments = await unappliedPaymentsForCustomer(actor, invoice.customer_id);
  const currency = invoice.currency;
  const writable = can(actor.role, "invoices:write");
  const payable = can(actor.role, "payments:write");
  const activeAllocations = allocations.filter((a) => !a.reversed_at);
  const hasActivity = activeAllocations.length > 0 || adjustments.length > 0;

  return (
    <div className="page">
      <PageHeader
        eyebrow={<>Receivables / Invoice</>}
        title={invoice.number}
        description={
          <>
            {invoice.customer_name} · issued {formatDate(invoice.issue_date)} · due {formatDate(invoice.due_date)} ·{" "}
            <StatusBadge status={invoice.display_status} />
          </>
        }
        actions={
          <>
            <Link className="btn btn-ghost" href="/invoices">Back to invoices</Link>
            <Link className="btn" href={`/customers/${invoice.customer_id}`}>Customer account</Link>
            {invoice.status === "draft" && writable ? (
              <ActionButton
                endpoint={`/api/v1/invoices/${invoice.id}/issue`}
                label="Issue invoice"
                variant="primary"
                confirmMessage="Issue this draft invoice and post it to the ledger?"
                doneMessage="Invoice issued."
              />
            ) : null}
          </>
        }
      />

      <div className="split">
        <div className="stack">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Invoice lines</h2>
              <span className="panel-note">{currency} · {invoice.status === "cancelled" ? "cancelled" : invoice.status === "draft" ? "draft — not posted" : "posted"}</span>
            </div>
            <div className="panel-body flush">
              <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                <table className="data">
                  <thead>
                    <tr><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th></tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => (
                      <tr key={line.id}>
                        <td>{line.description}</td>
                        <td className="num">{line.quantity}</td>
                        <td className="num"><Money minor={line.unit_price_minor} currency={currency} /></td>
                        <td className="num"><Money minor={line.amount_minor} currency={currency} /></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr><td colSpan={3} className="muted">Subtotal</td><td className="num"><Money minor={invoice.subtotal_minor} currency={currency} /></td></tr>
                    <tr><td colSpan={3} className="muted">Tax</td><td className="num"><Money minor={invoice.tax_minor} currency={currency} /></td></tr>
                    <tr className="table-total"><td colSpan={3}>Total</td><td className="num"><Money minor={invoice.total_minor} currency={currency} /></td></tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Payment allocations</h2>
              <span className="panel-note">Every application posts a balanced journal</span>
            </div>
            <div className="panel-body flush">
              {allocations.length === 0 ? (
                <div className="table-empty">No payments have been applied to this invoice.</div>
              ) : (
                <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                  <table className="data">
                    <thead>
                      <tr><th>Applied</th><th>Payment</th><th className="num">Amount</th><th>State</th><th className="actions">Action</th></tr>
                    </thead>
                    <tbody>
                      {allocations.map((allocation) => (
                        <tr key={allocation.id}>
                          <td className="nowrap">{formatDate(allocation.created_at)}</td>
                          <td>
                            <Link className="mono" href={`/payments/${allocation.payment_id}`}>
                              {allocation.payment_reference ?? allocation.payment_id.slice(-8)}
                            </Link>
                          </td>
                          <td className="num"><Money minor={allocation.amount_minor} currency={currency} /></td>
                          <td>
                            {allocation.reversed_at ? (
                              <span title={allocation.reversal_reason ?? ""}><StatusBadge status="reversed" /></span>
                            ) : (
                              <StatusBadge status="active" label="active" />
                            )}
                          </td>
                          <td className="actions">
                            {!allocation.reversed_at && payable ? (
                              <PromptActionButton
                                endpoint={`/api/v1/allocations/${allocation.id}/reverse`}
                                label="Reverse"
                                promptLabel="Reason for reversing this allocation (recorded in the audit log)"
                                confirmMessage="Reverse this allocation and post the correcting journal?"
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

          {adjustments.length > 0 ? (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Adjustments</h2>
                <span className="panel-note">Credit notes reduce the receivable</span>
              </div>
              <div className="panel-body flush">
                <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                  <table className="data">
                    <thead>
                      <tr><th>Date</th><th>Reason</th><th className="num">Credit</th><th>State</th><th className="actions">Action</th></tr>
                    </thead>
                    <tbody>
                      {adjustments.map((adjustment) => (
                        <tr key={adjustment.id}>
                          <td>{formatDate(adjustment.created_at)}</td>
                          <td>{adjustment.reason}</td>
                          <td className="num"><Money minor={adjustment.amount_minor} currency={currency} /></td>
                          <td>{adjustment.reversed_at ? <StatusBadge status="reversed" /> : <StatusBadge status="active" label="active" />}</td>
                          <td className="actions">
                            {!adjustment.reversed_at && writable ? (
                              <PromptActionButton
                                endpoint={`/api/v1/adjustments/${adjustment.id}/reverse`}
                                label="Reverse"
                                promptLabel="Reason for reversing this credit adjustment"
                                confirmMessage="Reverse the adjustment and post the correcting journal?"
                                variant="danger"
                              />
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          ) : null}

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Ledger trace</h2>
              <span className="panel-note">Journals referencing this invoice</span>
            </div>
            <div className="panel-body flush">
              {journals.length === 0 ? (
                <div className="table-empty">No journals yet. Draft invoices are not posted.</div>
              ) : (
                <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                  <table className="data">
                    <thead>
                      <tr><th>Journal</th><th>Date</th><th>Memo</th><th>State</th></tr>
                    </thead>
                    <tbody>
                      {journals.map((journal) => (
                        <tr key={journal.id}>
                          <td className="mono">JE-{String(journal.number).padStart(6, "0")}</td>
                          <td className="nowrap">{formatDate(journal.entry_date)}</td>
                          <td>
                            {journal.memo}
                            {journal.reversal_of ? <div className="cell-sub">Reversal entry</div> : null}
                          </td>
                          <td>
                            {journal.reversed_by_journal_id ? (
                              <StatusBadge status="reversed" label="reversed" />
                            ) : (
                              <StatusBadge status={journal.status} />
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        </div>

        <div className="stack">
          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Balance</h2></div>
            <div className="panel-body">
              <div className="stat-label">Outstanding</div>
              <div className="amount-hero">
                <Money minor={invoice.outstanding_minor} currency={currency} />
              </div>
              <div className="divider" />
              <dl className="dl">
                <dt>Invoice total</dt><dd className="num"><Money minor={invoice.total_minor} currency={currency} /></dd>
                <dt>Payments applied</dt><dd className="num"><Money minor={invoice.paid_minor} currency={currency} /></dd>
                <dt>Adjustments</dt><dd className="num"><Money minor={invoice.adjusted_minor} currency={currency} /></dd>
                <dt>Balance</dt><dd className="num strong"><Money minor={invoice.outstanding_minor} currency={currency} /></dd>
              </dl>
              {invoice.status === "issued" && invoice.outstanding_minor > 0 && payable ? (
                <>
                  <div className="form-section-label">Apply a payment</div>
                  <InvoiceAllocationForm
                    invoiceId={invoice.id}
                    currency={currency}
                    outstandingMinor={invoice.outstanding_minor}
                    payments={payments}
                  />
                </>
              ) : null}
              {invoice.status === "issued" && invoice.outstanding_minor <= 0 ? (
                <div className="alert alert-success" style={{ marginTop: 12 }}>
                  {invoice.display_status === "credited"
                    ? "Invoice is settled by credit adjustments."
                    : "Invoice is settled in full."}
                </div>
              ) : null}
              {invoice.status === "cancelled" ? (
                <div className="alert alert-warning" style={{ marginTop: 12 }}>
                  Cancelled invoice. The original journal was reversed; amounts remain on record.
                </div>
              ) : null}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Account</h2></div>
            <div className="panel-body">
              <KeyValue
                rows={[
                  { k: "Customer", v: <Link href={`/customers/${invoice.customer_id}`}>{invoice.customer_name}</Link> },
                  { k: "Email", v: invoice.customer_email ?? "—" },
                  { k: "External ref", v: invoice.customer_ref ?? "—" },
                  { k: "Currency", v: currency },
                  { k: "Issue date", v: formatDate(invoice.issue_date) },
                  { k: "Due date", v: formatDate(invoice.due_date) },
                ]}
              />
            </div>
          </section>

          {writable && (invoice.status === "issued" || invoice.status === "draft") ? (
            <section className="panel">
              <div className="panel-head"><h2 className="panel-title">Adjustments & corrections</h2></div>
              <div className="panel-body">
                {invoice.status === "issued" ? (
                  <>
                    <h3 className="form-section-label" style={{ marginTop: 0 }}>Credit adjustment</h3>
                    <ApiForm
                      endpoint={`/api/v1/invoices/${invoice.id}/adjust`}
                      submitLabel="Post adjustment"
                      submitVariant="default"
                      successMessage="Adjustment posted."
                      footer={null}
                      className="compact-form"
                    >
                      <div className="form-grid">
                        <div className="field">
                          <label htmlFor="adjust-amount">Amount ({currency})</label>
                          <input id="adjust-amount" name="amount" inputMode="decimal" required placeholder="0.00" />
                        </div>
                        <div className="field">
                          <label htmlFor="adjust-reason">Reason</label>
                          <input id="adjust-reason" name="reason" required minLength={3} placeholder="Service credit" />
                        </div>
                      </div>
                    </ApiForm>
                    <div className="divider" />
                  </>
                ) : null}
                <ApiForm
                  endpoint={`/api/v1/invoices/${invoice.id}/cancel`}
                  submitLabel={invoice.status === "draft" ? "Discard draft" : "Cancel invoice"}
                  submitVariant="danger"
                  confirmMessage={
                    hasActivity
                      ? "This invoice has allocations or active adjustments; cancellation will be refused until they are reversed. Continue?"
                      : "Cancel this invoice? The original journal will be reversed, never edited."
                  }
                  successMessage="Invoice cancelled."
                >
                  <div className="field">
                    <label htmlFor="cancel-reason">Cancellation reason</label>
                    <textarea id="cancel-reason" name="reason" required minLength={3} placeholder="Why is this invoice being cancelled?" />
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
