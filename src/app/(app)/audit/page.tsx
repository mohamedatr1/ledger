import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getPageActor } from "@/server/auth";
import { verifyAuditChain } from "@/server/audit";
import { can } from "@/lib/rbac";
import { formatDateTime } from "@/lib/format";
import { escapeLike } from "@/server/customers";
import { EmptyState, PageHeader, Pagination, StatusBadge } from "@/components/ui";
import { one, pageFrom, queryRecord, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Audit history" };
export const dynamic = "force-dynamic";

interface AuditRow {
  id: string;
  actor_label: string;
  action: string;
  entity_type: string;
  entity_id: string;
  summary: string;
  metadata_json: string;
  created_at: string;
  hash: string;
  prev_hash: string | null;
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "audit:read")) {
    return <div className="page"><PageHeader title="Audit history" /><div className="alert alert-error">Your role does not permit access to audit history.</div></div>;
  }
  const sp = await searchParams;
  const { page, pageSize } = pageFrom(sp);
  const q = one(sp.q) ?? "";
  const action = one(sp.action) ?? "";
  const entityType = one(sp.entityType) ?? "";
  const from = one(sp.from) ?? "";
  const to = one(sp.to) ?? "";
  const db = getDb();
  const conditions = ["org_id = ?"];
  const params: unknown[] = [actor.orgId];
  if (q) {
    conditions.push("summary LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(q)}%`);
  }
  if (action) {
    conditions.push("action LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(action)}%`);
  }
  if (entityType) {
    conditions.push("entity_type = ?");
    params.push(entityType);
  }
  if (from) {
    conditions.push("substr(created_at, 1, 10) >= ?");
    params.push(from);
  }
  if (to) {
    conditions.push("substr(created_at, 1, 10) <= ?");
    params.push(to);
  }
  const where = conditions.join(" AND ");
  const total = (await db.prepare(`SELECT COUNT(*) AS c FROM audit_events WHERE ${where}`).get(...params) as { c: number }).c;
  const rows = await db
    .prepare(
      `SELECT id, actor_label, action, entity_type, entity_id, summary, metadata_json, created_at, hash, prev_hash
       FROM audit_events WHERE ${where} ORDER BY seq DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize) as AuditRow[];
  const verification = await verifyAuditChain(db, actor.orgId);
  const entityTypes = await db
    .prepare("SELECT DISTINCT entity_type FROM audit_events WHERE org_id = ? ORDER BY entity_type")
    .all(actor.orgId) as Array<{ entity_type: string }>;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Governance"
        title="Audit history"
        description="Append-only, hash-chained events. Each event commits in the same transaction as the financial change it describes. Updates and deletes are rejected by database triggers."
        actions={
          <StatusBadge
            status={verification.ok ? "matched" : "critical"}
            label={verification.ok ? `chain verified آ· ${verification.checked} events` : "chain broken"}
          />
        }
      />

      {!verification.ok ? (
        <div className="alert alert-error" style={{ marginBottom: 14 }}>
          <div>
            <div className="alert-title">Audit chain verification failed</div>
            {verification.reason} at event {verification.brokenAt}. Escalate to an administrator immediately.
          </div>
        </div>
      ) : null}

      <form className="filters" method="get" action="/audit">
        <div className="field grow">
          <label htmlFor="q">Summary</label>
          <input id="q" className="input" name="q" defaultValue={q} placeholder="Search event summaries" />
        </div>
        <div className="field">
          <label htmlFor="action">Action</label>
          <input id="action" className="input" name="action" defaultValue={action} placeholder="e.g. payment" />
        </div>
        <div className="field">
          <label htmlFor="entityType">Entity</label>
          <select id="entityType" name="entityType" defaultValue={entityType} className="input">
            <option value="">All entities</option>
            {entityTypes.map((type) => <option key={type.entity_type} value={type.entity_type}>{type.entity_type}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="from">From</label>
          <input id="from" className="input" type="date" name="from" defaultValue={from} />
        </div>
        <div className="field">
          <label htmlFor="to">To</label>
          <input id="to" className="input" type="date" name="to" defaultValue={to} />
        </div>
        <button className="btn" type="submit">Apply</button>
        {q || action || entityType || from || to ? <Link className="btn btn-ghost" href="/audit">Reset</Link> : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState title="No audit events match" text="Try clearing the filters." mark="â‰،" />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption className="visually-hidden">Audit events in reverse chronological order</caption>
            <thead>
              <tr><th>When (UTC)</th><th>Actor</th><th>Action</th><th>Summary</th><th>Entity</th><th>Chain hash</th></tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                let metadata = "{}";
                try {
                  metadata = JSON.stringify(JSON.parse(row.metadata_json), null, 2);
                } catch {
                  metadata = row.metadata_json;
                }
                return (
                  <tr key={row.id}>
                    <td className="nowrap small">{formatDateTime(row.created_at)}</td>
                    <td className="small">{row.actor_label}</td>
                    <td className="mono tiny">{row.action}</td>
                    <td>
                      <div>{row.summary}</div>
                      <details style={{ marginTop: 3 }}>
                        <summary className="tiny faint" style={{ cursor: "pointer" }}>Metadata</summary>
                        <pre className="code-block" style={{ marginTop: 6, maxWidth: 420 }}>{metadata}</pre>
                      </details>
                    </td>
                    <td className="tiny">
                      <div>{row.entity_type}</div>
                      <div className="mono faint">{row.entity_id.slice(0, 18)}</div>
                    </td>
                    <td>
                      <span className="mono tiny" title={`hash ${row.hash}\nprevious ${row.prev_hash ?? "none"}`}>
                        {row.hash.slice(0, 10)}â€¦
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        path="/audit"
        params={{ ...queryRecord(sp, ["q", "action", "entityType", "from", "to"]), pageSize: String(pageSize) }}
        page={page}
        totalPages={Math.max(1, Math.ceil(total / pageSize))}
        total={total}
      />
      <p className="tiny faint" style={{ marginTop: 12 }}>
        Verification recomputes the SHA-256 chain over every event. Chain integrity proves internal consistency, not
        the truth of the recorded action; financial evidence remains in the journals and source records.
      </p>
    </div>
  );
}

