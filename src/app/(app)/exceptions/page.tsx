import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { listExceptions, type ExceptionListRow } from "@/server/exceptions";
import { can } from "@/lib/rbac";
import { formatDate } from "@/lib/format";
import { Badge, EmptyState, PageHeader, Pagination, StatusBadge, Tabs } from "@/components/ui";
import { one, pageFrom, queryRecord, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Exceptions" };
export const dynamic = "force-dynamic";

function severityTone(severity: string): "red" | "amber" | "gray" | "blue" {
  if (severity === "critical") return "red";
  if (severity === "high") return "amber";
  if (severity === "medium") return "blue";
  return "gray";
}

export default async function ExceptionsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "exceptions:read")) {
    return <div className="page"><PageHeader title="Exceptions" /><div className="alert alert-error">Your role does not permit access to exceptions.</div></div>;
  }
  const sp = await searchParams;
  const { page, pageSize } = pageFrom(sp);
  const status = one(sp.status) ?? "";
  const severity = one(sp.severity) ?? "";
  const type = one(sp.type) ?? "";
  const q = one(sp.q) ?? "";
  const result = await listExceptions(actor, {
    status: status || undefined,
    severity: severity || undefined,
    type: type || undefined,
    q: q || undefined,
    page,
    pageSize,
  });
  const rows = result.rows as ExceptionListRow[];
  const counts = result.counts;
  const totalAll = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Governance"
        title="Exceptions & review"
        description="A single queue for unmatched transactions, ambiguous matches, duplicate candidates, invalid imports, over/underpayments and reversals. Ownership and resolution history are auditable."
        actions={can(actor.role, "exceptions:write") ? <Link className="btn btn-primary" href="/exceptions/new">Open exception</Link> : null}
      />
      <Tabs
        label="Exception status"
        items={[
          { href: "/exceptions", label: "All", count: totalAll, active: !status },
          { href: "/exceptions?status=open", label: "Open", count: counts.open ?? 0, active: status === "open" },
          { href: "/exceptions?status=in_review", label: "In review", count: counts.in_review ?? 0, active: status === "in_review" },
          { href: "/exceptions?status=resolved", label: "Resolved", count: counts.resolved ?? 0, active: status === "resolved" },
          { href: "/exceptions?status=dismissed", label: "Dismissed", count: counts.dismissed ?? 0, active: status === "dismissed" },
        ]}
      />
      <form className="filters" method="get" action="/exceptions">
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <div className="field grow">
          <label htmlFor="q">Search</label>
          <input id="q" className="input" name="q" defaultValue={q} placeholder="Title or description" />
        </div>
        <div className="field">
          <label htmlFor="severity">Severity</label>
          <select id="severity" name="severity" defaultValue={severity} className="input">
            <option value="">All severities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="type">Type</label>
          <select id="type" name="type" defaultValue={type} className="input">
            <option value="">All types</option>
            <option value="unmatched_transaction">Unmatched transaction</option>
            <option value="ambiguous_match">Ambiguous match</option>
            <option value="duplicate_candidate">Duplicate candidate</option>
            <option value="import_validation">Import validation</option>
            <option value="overpayment">Overpayment</option>
            <option value="underpayment">Underpayment</option>
            <option value="reversal">Reversal</option>
            <option value="suspicious_activity">Suspicious activity</option>
          </select>
        </div>
        <button className="btn" type="submit">Apply</button>
        {q || severity || type ? <Link className="btn btn-ghost" href={status ? `/exceptions?status=${status}` : "/exceptions"}>Reset</Link> : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState
          title={q || severity || type ? "No exceptions match these filters" : "No exceptions raised"}
          text={q || severity || type ? "Adjust the filters." : "Unmatched transactions, duplicate imports and reversals will appear here for review."}
          mark="✓"
        />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption className="visually-hidden">Exception work queue</caption>
            <thead>
              <tr>
                <th>Severity</th>
                <th>Exception</th>
                <th>Type</th>
                <th>Owner</th>
                <th>Updated</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td><Badge tone={severityTone(row.severity)}>{row.severity}</Badge></td>
                  <td>
                    <Link className="cell-title" href={`/exceptions/${row.id}`}>{row.title}</Link>
                    <div className="cell-sub">{row.comment_count} comment{row.comment_count === 1 ? "" : "s"} · opened by {row.created_by_name}</div>
                  </td>
                  <td className="small">{row.type.replace(/_/g, " ")}</td>
                  <td className="small">{row.assignee_name ?? <span className="faint">Unassigned</span>}</td>
                  <td className="nowrap small faint">{formatDate(row.updated_at)}</td>
                  <td><StatusBadge status={row.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        path="/exceptions"
        params={{ ...queryRecord(sp, ["status", "severity", "type", "q"]), pageSize: String(pageSize) }}
        page={page}
        totalPages={Math.max(1, Math.ceil(result.total / pageSize))}
        total={result.total}
      />
    </div>
  );
}
