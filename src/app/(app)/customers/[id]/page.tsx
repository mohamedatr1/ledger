import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { getCustomer, customerStatement } from "@/server/customers";
import { can } from "@/lib/rbac";
import { formatDate, relativeDays } from "@/lib/format";
import { EmptyState, Money, PageHeader, Stat, StatusBadge, KeyValue, Money as MoneyText } from "@/components/ui";
import { one, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Customer" };
export const dynamic = "force-dynamic";

interface InvoiceRow {
  id: string;
  number: string;
  issue_date: string;
  due_date: string;
  total_minor: number;
  outstanding_minor: number;
  paid_minor: number;
  status: string;
}
interface PaymentRow {
  id: string;
  received_at: string;
  reference: string | null;
  amount_minor: number;
  unallocated_minor: number;
  status: string;
  method: string;
}
interface StatementRow {
  date: string;
  type: string;
  reference: string;
  description: string;
  debit_minor: number;
  credit_minor: number;
  balance_minor: number;
}

export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  const { id } = await params;
  const sp = await searchParams;
  let data;
  try {
    data = await getCustomer(actor, id);
  } catch {
    notFound();
  }
  const statement = await customerStatement(actor, id, {
    from: one(sp.from) || undefined,
    to: one(sp.to) || undefined,
  });
  const invoices = data.invoices as unknown as InvoiceRow[];
  const payments = data.payments as unknown as PaymentRow[];
  const rows = statement.rows as StatementRow[];
  const currency = actor.baseCurrency;
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="page">
      <PageHeader
        eyebrow={`Customers / ${data.customer.external_ref ?? "Account"}`}
        title={data.customer.name}
        description={
          <span>
            {data.customer.email ?? "No billing email"} · {data.customer.phone ?? "No phone"} ·{" "}
            <StatusBadge status={data.customer.status} />
          </span>
        }
        actions={
          <>
            <Link className="btn btn-ghost" href="/customers">Back to customers</Link>
            {can(actor.role, "customers:write") ? <Link className="btn" href={`/customers/${id}/edit`}>Edit profile</Link> : null}
            {can(actor.role, "invoices:write") ? <Link className="btn btn-primary" href={`/invoices/new?customerId=${id}`}>New invoice</Link> : null}
          </>
        }
      />

      <div className="stat-grid">
        <Stat label="Outstanding" value={<Money minor={data.totals.outstanding_minor} currency={currency} />} foot={<>{data.totals.outstanding_minor > 0 ? "unpaid balance" : "account settled"}</>} />
        <Stat label="Overdue" value={<Money minor={data.totals.overdue_minor} currency={currency} />} tone={data.totals.overdue_minor > 0 ? "negative" : undefined} foot="past due date" />
        <Stat label="Invoiced to date" value={<Money minor={data.totals.invoiced_minor} currency={currency} />} foot="issued invoices only" />
        <Stat label="Unapplied funds" value={<Money minor={data.unapplied.total} currency={currency} />} foot={<>{data.unapplied.count} payment{data.unapplied.count === 1 ? "" : "s"} available to allocate</>} />
      </div>

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Invoices</h2>
            <span className="panel-note">Latest 25</span>
          </div>
          <div className="panel-body flush">
            {invoices.length === 0 ? (
              <EmptyState title="No invoices" text="Issue an invoice to establish a receivable for this customer." />
            ) : (
              <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
                <table className="data">
                  <thead>
                    <tr><th>Invoice</th><th>Due</th><th className="num">Total</th><th className="num">Outstanding</th><th>Status</th></tr>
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
                              : invoice.paid_minor > 0
                                ? "partially_paid"
                                : "open"
                          : invoice.status;
                      return (
                        <tr key={invoice.id}>
                          <td><Link className="cell-title" href={`/invoices/${invoice.id}`}>{invoice.number}</Link><div className="cell-sub">{formatDate(invoice.issue_date)}</div></td>
                          <td className="nowrap">{formatDate(invoice.due_date)}<div className="cell-sub">{relativeDays(invoice.due_date, today)}</div></td>
                          <td className="num"><Money minor={invoice.total_minor} currency={currency} /></td>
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

        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Profile</h2>
            <span className="panel-note">Account details</span>
          </div>
          <div className="panel-body">
            <KeyValue
              rows={[
                { k: "External reference", v: data.customer.external_ref ?? "—" },
                { k: "Billing email", v: data.customer.email ?? "—" },
                { k: "Phone", v: data.customer.phone ?? "—" },
                { k: "Customer since", v: formatDate(data.customer.created_at) },
                { k: "Billing address", v: data.customer.billing_address ?? "—" },
                { k: "Notes", v: data.customer.notes ?? "—" },
              ]}
            />
          </div>
        </section>
      </div>

      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Account statement</h2>
            <div className="panel-note">
              Debits are invoices; credits are applied payments and adjustments. Unapplied funds are shown separately.
            </div>
          </div>
          <form className="inline-form" method="get">
            <label className="visually-hidden" htmlFor="from">From</label>
            <input className="input" type="date" id="from" name="from" defaultValue={one(sp.from) ?? ""} />
            <label className="visually-hidden" htmlFor="to">To</label>
            <input className="input" type="date" id="to" name="to" defaultValue={one(sp.to) ?? ""} />
            <button className="btn btn-sm" type="submit">Apply</button>
            <Link className="btn btn-sm btn-ghost" href={`/customers/${id}`}>Clear</Link>
          </form>
        </div>
        <div className="panel-body flush">
          {rows.length === 0 ? (
            <div className="table-empty">No account activity in this range.</div>
          ) : (
            <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
              <table className="data">
                <caption className="visually-hidden">Customer account statement</caption>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Type</th>
                    <th>Reference</th>
                    <th className="num">Debit</th>
                    <th className="num">Credit</th>
                    <th className="num">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {statement.opening_minor !== 0 ? (
                    <tr>
                      <td colSpan={5} className="small faint">Opening balance before {formatDate(statement.range.from ?? rows[0].date)}</td>
                      <td className="num"><Money minor={statement.opening_minor} currency={currency} /></td>
                    </tr>
                  ) : null}
                  {rows.map((row, index) => (
                    <tr key={`${row.reference}-${index}`}>
                      <td className="nowrap">{formatDate(row.date)}</td>
                      <td><span className="tag">{row.type.replace(/_/g, " ")}</span></td>
                      <td>
                        <div className="cell-title">{row.reference}</div>
                        <div className="cell-sub">{row.description}</div>
                      </td>
                      <td className="num">{row.debit_minor ? <Money minor={row.debit_minor} currency={currency} /> : <span className="faint">—</span>}</td>
                      <td className="num">{row.credit_minor ? <Money minor={row.credit_minor} currency={currency} /> : <span className="faint">—</span>}</td>
                      <td className="num"><strong><Money minor={row.balance_minor} currency={currency} /></strong></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="table-total">
                    <td colSpan={5}>Closing receivable balance</td>
                    <td className="num"><Money minor={statement.closing_minor} currency={currency} /></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
        <div className="panel-foot">
          <span>Statement generated {formatDate(statement.generated_at)} · all amounts {currency}</span>
          <span>Unapplied funds available: <MoneyText minor={statement.unapplied_minor} currency={currency} /></span>
        </div>
      </section>

      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head">
          <h2 className="panel-title">Payments received</h2>
          <Link className="btn btn-sm btn-ghost" href={`/payments?customerId=${id}`}>All payments</Link>
        </div>
        <div className="panel-body flush">
          {payments.length === 0 ? (
            <div className="table-empty">No payments recorded for this customer.</div>
          ) : (
            <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
              <table className="data">
                <thead>
                  <tr><th>Received</th><th>Reference</th><th>Method</th><th className="num">Amount</th><th className="num">Unapplied</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {payments.map((payment) => (
                    <tr key={payment.id}>
                      <td><Link href={`/payments/${payment.id}`}>{formatDate(payment.received_at)}</Link></td>
                      <td className="mono">{payment.reference ?? payment.id.slice(-8)}</td>
                      <td className="small">{payment.method.replace(/_/g, " ")}</td>
                      <td className="num"><Money minor={payment.amount_minor} currency={currency} /></td>
                      <td className="num"><Money minor={payment.unallocated_minor} currency={currency} /></td>
                      <td><StatusBadge status={payment.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
