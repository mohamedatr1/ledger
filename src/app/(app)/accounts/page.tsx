import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { listCustomers, type CustomerListRow } from "@/server/customers";
import { can } from "@/lib/rbac";
import { formatDate } from "@/lib/format";
import { EmptyState, Money, PageHeader, Pagination, Stat } from "@/components/ui";
import { one, pageFrom, queryRecord, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Accounts" };
export const dynamic = "force-dynamic";

export default async function AccountsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "customers:read")) {
    return <div className="page"><PageHeader title="Accounts" /><div className="alert alert-error">Your role does not permit access to customer accounts.</div></div>;
  }
  const sp = await searchParams;
  const { page, pageSize } = pageFrom(sp);
  const q = one(sp.q) ?? "";
  const result = await listCustomers(actor, {
    q: q || undefined,
    status: "active",
    sort: one(sp.sort) ?? "balance",
    page,
    pageSize,
  });
  const rows = result.rows as CustomerListRow[];
  const currency = actor.baseCurrency;
  const totals = rows.reduce(
    (acc, row) => ({
      outstanding: acc.outstanding + row.outstanding_minor,
      overdue: acc.overdue + row.overdue_minor,
      unapplied: acc.unapplied + row.unapplied_minor,
    }),
    { outstanding: 0, overdue: 0, unapplied: 0 },
  );

  return (
    <div className="page">
      <PageHeader
        eyebrow="Receivables"
        title="Customer accounts"
        description="A balance-first view of every customer account. Open a customer for the full statement, invoices and payment history."
        actions={<Link className="btn" href="/customers">Customer directory</Link>}
      />
      <div className="stat-grid">
        <Stat label="Outstanding · this page" value={<Money minor={totals.outstanding} currency={currency} />} foot={`${rows.length} accounts shown`} />
        <Stat label="Overdue · this page" value={<Money minor={totals.overdue} currency={currency} />} tone={totals.overdue > 0 ? "negative" : undefined} foot="past due" />
        <Stat label="Unapplied funds · this page" value={<Money minor={totals.unapplied} currency={currency} />} foot="available to allocate" />
        <Stat label="Active accounts" value={result.total} foot="across all pages" />
      </div>
      <form className="filters" method="get" action="/accounts">
        <div className="field grow">
          <label htmlFor="q">Search accounts</label>
          <input id="q" className="input" name="q" defaultValue={q} placeholder="Customer name, email or external reference" />
        </div>
        <div className="field">
          <label htmlFor="sort">Sort by</label>
          <select id="sort" name="sort" defaultValue={one(sp.sort) ?? "balance"} className="input">
            <option value="balance">Balance (high to low)</option>
            <option value="name">Name A–Z</option>
            <option value="newest">Newest customer</option>
          </select>
        </div>
        <button className="btn" type="submit">Apply</button>
        {q ? <Link className="btn btn-ghost" href="/accounts">Reset</Link> : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState
          title="No customer accounts"
          text="Create customers and issue invoices to populate account balances."
          action={<Link className="btn btn-primary" href="/customers/new">New customer</Link>}
        />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption className="visually-hidden">Customer account balances</caption>
            <thead>
              <tr>
                <th>Account</th>
                <th className="num">Outstanding</th>
                <th className="num">Overdue</th>
                <th className="num">Unapplied</th>
                <th className="num">Open invoices</th>
                <th>Last activity</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <Link className="cell-title" href={`/customers/${row.id}`}>{row.name}</Link>
                    <div className="cell-sub">{row.external_ref ?? row.email ?? "No reference"}</div>
                  </td>
                  <td className="num"><strong><Money minor={row.outstanding_minor} currency={currency} /></strong></td>
                  <td className="num">{row.overdue_minor > 0 ? <Money minor={row.overdue_minor} currency={currency} /> : "—"}</td>
                  <td className="num">{row.unapplied_minor > 0 ? <Money minor={row.unapplied_minor} currency={currency} /> : "—"}</td>
                  <td className="num">{row.open_invoices}</td>
                  <td className="small faint nowrap">{row.last_activity ? formatDate(row.last_activity) : "—"}</td>
                  <td className="actions"><Link className="btn btn-sm" href={`/customers/${row.id}`}>Statement</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        path="/accounts"
        params={{ ...queryRecord(sp, ["q", "sort"]), pageSize: String(pageSize) }}
        page={page}
        totalPages={Math.max(1, Math.ceil(result.total / pageSize))}
        total={result.total}
      />
    </div>
  );
}
