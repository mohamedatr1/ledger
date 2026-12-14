import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { listPayments, type PaymentListRow } from "@/server/payments";
import { can } from "@/lib/rbac";
import { formatDate } from "@/lib/format";
import { EmptyState, Money, PageHeader, Pagination, StatusBadge } from "@/components/ui";
import { one, pageFrom, queryRecord, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Payments" };
export const dynamic = "force-dynamic";

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "payments:read")) {
    return <div className="page"><PageHeader title="Payments" /><div className="alert alert-error">Your role does not permit access to payments.</div></div>;
  }
  const sp = await searchParams;
  const { page, pageSize } = pageFrom(sp);
  const q = one(sp.q) ?? "";
  const status = one(sp.status) ?? "";
  const method = one(sp.method) ?? "";
  const source = one(sp.source) ?? "";
  const from = one(sp.from) ?? "";
  const to = one(sp.to) ?? "";
  const result = await listPayments(actor, {
    q: q || undefined,
    status: status || undefined,
    method: method || undefined,
    source: source || undefined,
    from: from || undefined,
    to: to || undefined,
    sort: one(sp.sort) ?? "newest",
    page,
    pageSize,
  });
  const rows = result.rows as PaymentListRow[];
  const currency = actor.baseCurrency;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Cash operations"
        title="Payments"
        description="Recorded receipts from manual entry, imports and provider webhooks. Idempotency and external identifiers prevent the same money being recorded twice."
        actions={can(actor.role, "payments:write") ? <Link className="btn btn-primary" href="/payments/new">Record payment</Link> : null}
      />
      <form className="filters" method="get" action="/payments">
        <div className="field grow">
          <label htmlFor="q">Search</label>
          <input id="q" className="input" name="q" defaultValue={q} placeholder="Reference, external id or customer" />
        </div>
        <div className="field">
          <label htmlFor="status">Status</label>
          <select id="status" name="status" defaultValue={status} className="input">
            <option value="">All</option>
            <option value="unallocated">Unallocated</option>
            <option value="partially_allocated">Partially allocated</option>
            <option value="allocated">Allocated</option>
            <option value="partially_refunded">Partially refunded</option>
            <option value="refunded">Refunded</option>
            <option value="reversed">Reversed</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="method">Method</label>
          <select id="method" name="method" defaultValue={method} className="input">
            <option value="">All</option>
            <option value="bank_transfer">Bank transfer</option>
            <option value="card">Card</option>
            <option value="cash">Cash</option>
            <option value="check">Check</option>
            <option value="direct_debit">Direct debit</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="from">Received from</label>
          <input id="from" className="input" type="date" name="from" defaultValue={from} />
        </div>
        <div className="field">
          <label htmlFor="to">Received to</label>
          <input id="to" className="input" type="date" name="to" defaultValue={to} />
        </div>
        <button className="btn" type="submit">Apply</button>
        {q || status || method || from || to ? <Link className="btn btn-ghost" href="/payments">Reset</Link> : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState
          title={q || status || method ? "No payments match these filters" : "No payments yet"}
          text={q || status || method ? "Adjust the search or status filter." : "Record a customer payment or import a bank statement to reconcile."}
          action={can(actor.role, "payments:write") ? <Link className="btn btn-primary" href="/payments/new">Record payment</Link> : undefined}
        />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption className="visually-hidden">Payments with allocation and reconciliation state</caption>
            <thead>
              <tr>
                <th>Received</th>
                <th>Customer</th>
                <th>Reference</th>
                <th>Method</th>
                <th className="num">Amount</th>
                <th className="num">Unapplied</th>
                <th className="num">Reconciled</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((payment) => (
                <tr key={payment.id}>
                  <td className="nowrap"><Link href={`/payments/${payment.id}`}>{formatDate(payment.received_at)}</Link></td>
                  <td>{payment.customer_name ?? <span className="faint">Unassigned</span>}</td>
                  <td>
                    <span className="mono">{payment.reference ?? "—"}</span>
                    <div className="cell-sub">{payment.source.replace(/_/g, " ")}{payment.external_id ? ` · ${payment.external_id.slice(0, 18)}` : ""}</div>
                  </td>
                  <td className="small">{payment.method.replace(/_/g, " ")}</td>
                  <td className="num"><Money minor={payment.amount_minor} currency={payment.currency} /></td>
                  <td className="num">
                    {payment.unallocated_minor > 0 ? <Money minor={payment.unallocated_minor} currency={payment.currency} /> : <span className="faint">—</span>}
                  </td>
                  <td className="num">
                    {payment.reconciled_minor > 0 ? <Money minor={payment.reconciled_minor} currency={payment.currency} /> : <span className="faint">—</span>}
                  </td>
                  <td><StatusBadge status={payment.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        path="/payments"
        params={{ ...queryRecord(sp, ["q", "status", "method", "from", "to", "sort"]), pageSize: String(pageSize) }}
        page={page}
        totalPages={Math.max(1, Math.ceil(result.total / pageSize))}
        total={result.total}
      />
    </div>
  );
}
