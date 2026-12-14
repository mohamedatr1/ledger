import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { listInvoices, type InvoiceListRow } from "@/server/invoices";
import { can } from "@/lib/rbac";
import { formatDate, relativeDays } from "@/lib/format";
import { EmptyState, Money, PageHeader, Pagination, StatusBadge, Tabs } from "@/components/ui";
import { one, pageFrom, queryRecord, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Invoices" };
export const dynamic = "force-dynamic";

const TABS = [
  { value: "", label: "All" },
  { value: "outstanding", label: "Outstanding" },
  { value: "overdue", label: "Overdue" },
  { value: "paid", label: "Paid" },
  { value: "draft", label: "Draft" },
  { value: "cancelled", label: "Cancelled" },
];

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "invoices:read")) {
    return <div className="page"><PageHeader title="Invoices" /><div className="alert alert-error">Your role does not permit access to invoices.</div></div>;
  }
  const sp = await searchParams;
  const { page, pageSize } = pageFrom(sp);
  const q = one(sp.q) ?? "";
  const status = one(sp.status) ?? "";
  const sort = one(sp.sort) ?? "newest";
  const result = await listInvoices(actor, {
    q: q || undefined,
    status: status || undefined,
    sort,
    page,
    pageSize,
  });
  const rows = result.rows as InvoiceListRow[];
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Receivables"
        title="Invoices & obligations"
        description="Issued invoices post to accounts receivable immediately. Partially paid and overdue states are derived from allocations, adjustments and due dates — never stored as stale flags."
        actions={can(actor.role, "invoices:write") ? <Link className="btn btn-primary" href="/invoices/new">New invoice</Link> : null}
      />
      <Tabs
        label="Invoice status"
        items={TABS.map((tab) => ({
          href: tab.value ? `/invoices?status=${tab.value}` : "/invoices",
          label: tab.label,
          active: status === tab.value,
        }))}
      />
      <form className="filters" method="get" action="/invoices">
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <div className="field grow">
          <label htmlFor="q">Search</label>
          <input id="q" className="input" name="q" defaultValue={q} placeholder="Invoice number or customer" />
        </div>
        <div className="field">
          <label htmlFor="sort">Sort by</label>
          <select id="sort" name="sort" defaultValue={sort} className="input">
            <option value="newest">Newest issued</option>
            <option value="oldest">Oldest issued</option>
            <option value="due">Due date (soonest)</option>
            <option value="due_desc">Due date (latest)</option>
            <option value="amount">Total (high to low)</option>
            <option value="balance">Outstanding (high to low)</option>
          </select>
        </div>
        <button className="btn" type="submit">Apply</button>
        {q || sort !== "newest" ? <Link className="btn btn-ghost" href="/invoices">Reset</Link> : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState
          title={q || status ? "No invoices match these filters" : "No invoices yet"}
          text={q || status ? "Adjust the search or status filter." : "Create the first invoice to establish a receivable and post a balanced journal."}
          action={can(actor.role, "invoices:write") ? <Link className="btn btn-primary" href="/invoices/new">New invoice</Link> : undefined}
        />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption className="visually-hidden">Invoices, balances and derived status</caption>
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Customer</th>
                <th>Issued</th>
                <th>Due</th>
                <th className="num">Total</th>
                <th className="num">Paid</th>
                <th className="num">Outstanding</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((invoice) => (
                <tr key={invoice.id}>
                  <td><Link className="cell-title" href={`/invoices/${invoice.id}`}>{invoice.number}</Link></td>
                  <td>
                    <Link href={`/customers/${invoice.customer_id}`}>{invoice.customer_name}</Link>
                  </td>
                  <td className="nowrap faint small">{formatDate(invoice.issue_date)}</td>
                  <td className="nowrap">
                    {formatDate(invoice.due_date)}
                    <div className="cell-sub">
                      {invoice.display_status === "overdue"
                        ? `${invoice.days_overdue} days overdue`
                        : relativeDays(invoice.due_date, today)}
                    </div>
                  </td>
                  <td className="num"><Money minor={invoice.total_minor} currency={invoice.currency} /></td>
                  <td className="num">
                    {invoice.paid_minor > 0 ? <Money minor={invoice.paid_minor} currency={invoice.currency} /> : <span className="faint">—</span>}
                    {invoice.adjusted_minor > 0 ? <div className="cell-sub">−{invoice.adjusted_minor / 100} adjusted</div> : null}
                  </td>
                  <td className="num"><strong><Money minor={invoice.outstanding_minor} currency={invoice.currency} /></strong></td>
                  <td><StatusBadge status={invoice.display_status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        path="/invoices"
        params={{ ...queryRecord(sp, ["q", "status", "sort"]), pageSize: String(pageSize) }}
        page={page}
        totalPages={Math.max(1, Math.ceil(result.total / pageSize))}
        total={result.total}
      />
    </div>
  );
}
