import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { listImports, importSampleTemplates, type ImportListRow } from "@/server/imports";
import { can } from "@/lib/rbac";
import { formatDate, formatDateTime } from "@/lib/format";
import { EmptyState, PageHeader, Pagination, StatusBadge } from "@/components/ui";
import { one, pageFrom, queryRecord, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Imports" };
export const dynamic = "force-dynamic";

export default async function ImportsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "imports:read")) {
    return <div className="page"><PageHeader title="Imports" /><div className="alert alert-error">Your role does not permit access to imports.</div></div>;
  }
  const sp = await searchParams;
  const { page, pageSize } = pageFrom(sp);
  const status = one(sp.status) ?? "";
  const q = one(sp.q) ?? "";
  const result = await listImports(actor, { status: status || undefined, q: q || undefined, page, pageSize });
  const rows = result.rows as ImportListRow[];
  const templates = importSampleTemplates();

  return (
    <div className="page">
      <PageHeader
        eyebrow="Cash operations"
        title="Bank statement imports"
        description="Upload a CSV export, validate every row, review the preview, then confirm. Re-uploading the same file is blocked by checksum; overlapping rows are flagged as duplicates."
        actions={can(actor.role, "imports:write") ? <Link className="btn btn-primary" href="/imports/new">Import statement</Link> : null}
      />
      <form className="filters" method="get" action="/imports">
        <div className="field grow">
          <label htmlFor="q">File name</label>
          <input id="q" className="input" name="q" defaultValue={q} placeholder="Search uploads" />
        </div>
        <div className="field">
          <label htmlFor="status">Status</label>
          <select id="status" name="status" defaultValue={status} className="input">
            <option value="">All</option>
            <option value="uploaded">Awaiting mapping</option>
            <option value="preview_ready">Preview ready</option>
            <option value="confirmed">Confirmed</option>
            <option value="cancelled">Cancelled</option>
            <option value="failed">Failed</option>
          </select>
        </div>
        <button className="btn" type="submit">Apply</button>
        {q || status ? <Link className="btn btn-ghost" href="/imports">Reset</Link> : null}
      </form>

      {rows.length === 0 ? (
        <EmptyState
          title="No statements imported"
          text="Import a bank CSV to create statement transactions and begin reconciliation."
          action={can(actor.role, "imports:write") ? <Link className="btn btn-primary" href="/imports/new">Import statement</Link> : undefined}
          mark="⇥"
        />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <caption className="visually-hidden">Statement import history</caption>
            <thead>
              <tr>
                <th>File</th>
                <th>Status</th>
                <th className="num">Rows</th>
                <th className="num">Valid</th>
                <th className="num">Invalid</th>
                <th className="num">Duplicate</th>
                <th className="num">Imported</th>
                <th>Uploaded</th>
                <th>By</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <Link className="cell-title" href={`/imports/${row.id}`}>{row.filename}</Link>
                    <div className="cell-sub">{(row.size_bytes / 1024).toFixed(1)} KB</div>
                  </td>
                  <td><StatusBadge status={row.status} /></td>
                  <td className="num">{row.row_count}</td>
                  <td className="num">{row.valid_count}</td>
                  <td className="num">{row.invalid_count > 0 ? <span style={{ color: "var(--danger)" }}>{row.invalid_count}</span> : "—"}</td>
                  <td className="num">{row.duplicate_count > 0 ? <span style={{ color: "var(--warn)" }}>{row.duplicate_count}</span> : "—"}</td>
                  <td className="num">{row.imported_count}</td>
                  <td className="nowrap small">{formatDateTime(row.created_at)}</td>
                  <td className="small">{row.created_by_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        path="/imports"
        params={{ ...queryRecord(sp, ["q", "status"]), pageSize: String(pageSize) }}
        page={page}
        totalPages={Math.max(1, Math.ceil(result.total / pageSize))}
        total={result.total}
      />

      <div className="panel" style={{ marginTop: 22 }}>
        <div className="panel-head">
          <h2 className="panel-title">Accepted formats</h2>
          <span className="panel-note">Header row recommended</span>
        </div>
        <div className="panel-body">
          <div className="grid-2">
            {templates.map((template) => (
              <div key={template.name}>
                <div className="strong small">{template.name}</div>
                <div className="mono tiny faint" style={{ marginTop: 4 }}>{template.description}</div>
              </div>
            ))}
          </div>
          <div className="divider" />
          <p className="small muted">
            Amounts may use <span className="mono">1,234.56</span>, <span className="mono">1.234,56</span> or
            parenthesised negatives. Zero amounts are rejected; currencies other than {actor.baseCurrency} are
            rejected rather than converted. Duplicate rows are never silently imported.
          </p>
        </div>
      </div>
      <p className="tiny faint" style={{ marginTop: 12 }}>Import files are stored with their SHA-256 checksum. Same-file re-upload is rejected.</p>
      <span className="visually-hidden">Last updated {formatDate(new Date().toISOString())}</span>
    </div>
  );
}
