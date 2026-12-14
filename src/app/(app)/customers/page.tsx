import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { listCustomers, type CustomerListRow } from "@/server/customers";
import { can } from "@/lib/rbac";
import { formatDate } from "@/lib/format";
import { Money, PageHeader, Pagination, EmptyState, StatusBadge, Tabs } from "@/components/ui";
import { one, pageFrom, queryRecord, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Customers" };
export const dynamic = "force-dynamic";

export default async function CustomersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "customers:read")) {
    return <div className="page"><PageHeader title="Customers" /><div className="alert alert-error">Your role does not permit access to customers.</div></div>;
  }
  const sp = await searchParams;
  const { page, pageSize } = pageFrom(sp);
  const q = one(sp.q) ?? "";
  const status = one(sp.status) ?? "";
  const sort = one(sp.sort) ?? "newest";
  const result = await listCustomers(actor, {
    q: q || undefined,
    status: status || undefined,
    sort,
    page,
    pageSize,
  });
  const rows = result.rows as CustomerListRow[];

  return (
    <div className="page">
      <PageHeader
        eyebrow="Receivables"
        title="Customers"
        description="Account profiles, outstanding balances and unapplied funds. Balances are derived from issued invoices and active allocations."
        actions={can(actor.role, "customers:write") ? <Link className="btn btn-primary" href="/customers/new">New customer</Link> : null}
      />
      <Tabs
        label="Customer status"
        items={[
          { href: "/customers", label: "All", active: !status },
          { href: "/customers?status=active", label: "Active", active: status === "active" },
          { href: "/customers?status=archived", label: "Archived", active: status === "archived" },
        ]}
      />
      <form className="filters" method="get" action="/customers">
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <div className="field grow">
          <label htmlFor="q">Search</label>
          <input id="q" className="input" name="q" defaultValue={q} placeholder="Name, email or external reference" />
        </div>
        <div className="field">
          <label htmlFor="sort">Sort by</label>
          <select id="sort" name="sort" defaultValue={sort} className="input">
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
            <option value="name">Name A–Z</option>
            <option value="balance">Balance (high to low)</option>
          </select>
        </div>
        <button className="btn" type="submit">Apply</button>
        {q || sort !== "newest" ? <Link className="btn btn-ghost" href="/customers">Reset</Link> : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState
          title={q ? "No matching customers" : "No customers yet"}
          text={q ? "Try a different name, email or reference." : "Add a customer to create invoices and receive payments."}
          action={can(actor.role, "customers:write") ? <Link className="btn btn-primary" href="/customers/new">New customer</Link> : undefined}
        />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption className="visually-hidden">Customers with balances and last activity</caption>
            <thead>
              <tr>
                <th>Customer</th>
                <th>Status</th>
                <th className="num">Outstanding</th>
                <th className="num">Overdue</th>
                <th className="num">Unapplied funds</th>
                <th className="num">Open invoices</th>
                <th>Last activity</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((customer) => (
                <tr key={customer.id}>
                  <td>
                    <Link className="cell-title" href={`/customers/${customer.id}`}>{customer.name}</Link>
                    <div className="cell-sub">{customer.email ?? customer.external_ref ?? "No contact on file"}</div>
                  </td>
                  <td><StatusBadge status={customer.status} /></td>
                  <td className="num"><Money minor={customer.outstanding_minor} currency={actor.baseCurrency} /></td>
                  <td className="num">
                    {customer.overdue_minor > 0 ? (
                      <Money minor={customer.overdue_minor} currency={actor.baseCurrency} className="strong" />
                    ) : (
                      <span className="faint">—</span>
                    )}
                  </td>
                  <td className="num">
                    {customer.unapplied_minor > 0 ? (
                      <Money minor={customer.unapplied_minor} currency={actor.baseCurrency} />
                    ) : (
                      <span className="faint">—</span>
                    )}
                  </td>
                  <td className="num">{customer.open_invoices}</td>
                  <td className="nowrap small faint">
                    {customer.last_activity ? formatDate(customer.last_activity) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        path="/customers"
        params={{ ...queryRecord(sp, ["q", "status", "sort"]), pageSize: String(pageSize) }}
        page={page}
        totalPages={Math.max(1, Math.ceil(result.total / pageSize))}
        total={result.total}
      />
    </div>
  );
}
