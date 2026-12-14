import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { getImport } from "@/server/imports";
import { can } from "@/lib/rbac";
import { formatDate, formatDateTime } from "@/lib/format";
import { Money, PageHeader, Stat, StatusBadge, KeyValue } from "@/components/ui";
import { ImportMappingForm } from "@/components/ImportMappingForm";
import { ApiForm } from "@/components/ApiForm";
import { ActionButton } from "@/components/ActionButton";
import { EMPTY_MAPPING } from "@/lib/csv";

export const metadata: Metadata = { title: "Import report" };
export const dynamic = "force-dynamic";

interface ParsedRow {
  date?: string;
  description?: string;
  amountMinor?: number;
  currency?: string;
  reference?: string | null;
  counterparty?: string | null;
}

export default async function ImportDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  const { id } = await params;
  const sp = await searchParams;
  let data;
  try {
    data = await getImport(actor, id);
  } catch {
    notFound();
  }
  const record = data.import;
  const mapping = { ...EMPTY_MAPPING, ...data.meta.mapping };
  const headers = data.meta.headers;
  const rows = data.rows;
  const currency = actor.baseCurrency;
  const writable = can(actor.role, "imports:write");
  const editable = record.status === "uploaded" || record.status === "preview_ready";
  const confirmed = record.status === "confirmed";

  return (
    <div className="page">
      <PageHeader
        eyebrow="Cash operations / Import"
        title={record.filename}
        description={
          <>
            Uploaded {formatDateTime(record.created_at)} by {record.created_by_name} ·{" "}
            <StatusBadge status={record.status} />
          </>
        }
        actions={
          <>
            <Link className="btn btn-ghost" href="/imports">Back to imports</Link>
            {confirmed ? (
              <Link className="btn btn-primary" href={`/reconciliation?importId=${record.id}`}>Reconcile these transactions</Link>
            ) : null}
            {writable && editable ? (
              <ActionButton
                endpoint={`/api/v1/imports/${record.id}/cancel`}
                label="Cancel import"
                variant="danger"
                confirmMessage="Cancel this import? No statement transactions will be created."
                doneMessage="Import cancelled."
              />
            ) : null}
          </>
        }
      />

      {sp.confirmed ? (
        <div className="alert alert-success" style={{ marginBottom: 16 }} role="status">
          Import confirmed. {record.imported_count} statement transaction(s) are now available for reconciliation.
        </div>
      ) : null}

      <div className="stat-grid">
        <Stat label="Rows in file" value={record.row_count} foot="excluding header" />
        <Stat label="Valid" value={record.valid_count} foot="eligible to import" />
        <Stat label="Invalid" value={record.invalid_count} tone={record.invalid_count > 0 ? "negative" : undefined} foot="require mapping or data fixes" />
        <Stat label="Duplicates / imported" value={`${record.duplicate_count} / ${record.imported_count}`} foot="duplicates are never silently created" />
      </div>

      {confirmed ? (
        <div className="grid-2">
          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Import result</h2></div>
            <div className="panel-body">
              <KeyValue
                rows={[
                  { k: "Status", v: <StatusBadge status={record.status} /> },
                  { k: "File size", v: `${(record.size_bytes / 1024).toFixed(1)} KB` },
                  { k: "SHA-256", v: <span className="mono tiny" style={{ wordBreak: "break-all" }}>{record.sha256}</span> },
                  { k: "Confirmed", v: formatDateTime(record.confirmed_at) },
                  { k: "Rows imported", v: record.imported_count },
                  { k: "Rows skipped", v: record.invalid_count + record.duplicate_count },
                ]}
              />
              <div className="divider" />
              <div className="row">
                {data.txnCounts.map((count) => (
                  <span key={count.status} className="tag">{count.status}: {count.c}</span>
                ))}
              </div>
              <p className="small muted" style={{ marginTop: 12 }}>
                Statement transactions enter the reconciliation queue as unmatched. Matching is an operational
                assertion and does not change the ledger.
              </p>
            </div>
          </section>
          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Next action</h2></div>
            <div className="panel-body">
              {data.statementCount > 0 ? (
                <>
                  <p className="small muted">
                    {data.statementCount} transaction(s) are ready for reconciliation. The workbench suggests
                    candidates using amount, date, reference and customer evidence.
                  </p>
                  <div className="form-actions">
                    <Link className="btn btn-primary" href={`/reconciliation?importId=${record.id}`}>Open reconciliation</Link>
                  </div>
                </>
              ) : (
                <p className="small muted">No statement transactions were created from this file.</p>
              )}
              {(record.invalid_count > 0 || record.duplicate_count > 0) ? (
                <div className="callout" style={{ marginTop: 14 }}>
                  Skipped rows generated an exception for review. Open the exceptions queue to assign and resolve it.
                </div>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}

      {editable ? (
        <section className="panel" style={{ marginTop: confirmed ? 16 : 0 }}>
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Column mapping</h2>
              <div className="panel-note">The file is parsed only against this mapping. Changes re-validate every row.</div>
            </div>
            <span className="tag">{headers.length} columns</span>
          </div>
          <div className="panel-body">
            {writable ? (
              <ImportMappingForm
                importId={record.id}
                headers={headers}
                initial={mapping}
                resolvedDateFormat={data.meta.resolvedDateFormat}
              />
            ) : (
              <p className="small muted">Your role can view but not modify imports.</p>
            )}
          </div>
        </section>
      ) : null}

      {rows.length > 0 ? (
        <section className="panel" style={{ marginTop: 16 }}>
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Row preview</h2>
              <div className="panel-note">First {rows.length} rows · raw values stay available for remapping</div>
            </div>
            <div className="row">
              <span className="tag">valid {record.valid_count}</span>
              <span className="tag">invalid {record.invalid_count}</span>
              <span className="tag">duplicate {record.duplicate_count}</span>
            </div>
          </div>
          <div className="panel-body flush">
            <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
              <table className="data">
                <caption className="visually-hidden">Parsed statement rows</caption>
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Status</th>
                    <th>Date</th>
                    <th>Description</th>
                    <th>Reference</th>
                    <th className="num">Amount</th>
                    <th>Issues</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const parsed = (row.parsed ?? {}) as ParsedRow;
                    return (
                      <tr key={row.id}>
                        <td className="faint">{row.row_number}</td>
                        <td><StatusBadge status={row.status} /></td>
                        <td className="nowrap">{parsed.date ? formatDate(parsed.date) : <span className="faint">—</span>}</td>
                        <td>{parsed.description ?? <span className="faint">{row.cells.slice(0, 3).join(" · ") || "—"}</span>}</td>
                        <td className="small">{parsed.reference ?? <span className="faint">—</span>}</td>
                        <td className="num">
                          {typeof parsed.amountMinor === "number" ? (
                            <Money minor={parsed.amountMinor} currency={parsed.currency ?? currency} />
                          ) : (
                            <span className="faint">—</span>
                          )}
                        </td>
                        <td className="small" style={{ maxWidth: 320 }}>
                          {row.errors.length ? <span style={{ color: "var(--danger)" }}>{row.errors.join("; ")}</span> : <span className="faint">OK</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      {record.status === "preview_ready" && writable ? (
        <section className="panel" style={{ marginTop: 16 }}>
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Confirm import</h2>
              <div className="panel-note">Creates statement transactions for valid rows only. This action is audited.</div>
            </div>
          </div>
          <div className="panel-body">
            {record.invalid_count > 0 ? (
              <div className="alert alert-warning" style={{ marginBottom: 12 }}>
                <div>
                  <div className="alert-title">{record.invalid_count} row(s) failed validation</div>
                  Fix the mapping, or confirm with “skip invalid rows”. Skipped rows generate an exception and are
                  never imported.
                </div>
              </div>
            ) : null}
            {record.duplicate_count > 0 ? (
              <div className="alert alert-warning" style={{ marginBottom: 12 }}>
                {record.duplicate_count} duplicate row(s) will be skipped. They are never silently created.
              </div>
            ) : null}
            <ApiForm
              endpoint={`/api/v1/imports/${record.id}/confirm`}
              submitLabel="Confirm import"
              redirectTo={`/imports/${record.id}?confirmed=1`}
              confirmMessage="Confirm this import and create statement transactions?"
              successMessage="Import confirmed."
            >
              {record.invalid_count > 0 ? (
                <label className="checkbox">
                  <input type="checkbox" name="skipInvalid" value="true" />
                  <span>
                    Skip the {record.invalid_count} invalid row(s) and import the remaining valid rows. This is
                    recorded as an import-validation exception.
                  </span>
                </label>
              ) : (
                <p className="small muted">{record.valid_count} valid row(s) will be imported. Duplicate rows are skipped.</p>
              )}
            </ApiForm>
          </div>
        </section>
      ) : null}

      {record.status === "cancelled" ? (
        <div className="alert alert-warning" style={{ marginTop: 16 }}>
          This import was cancelled before confirmation. No statement transactions were created.
        </div>
      ) : null}
      {record.status === "failed" ? (
        <div className="alert alert-error" style={{ marginTop: 16 }}>
          Import failed: {record.error_message ?? "unknown error"}
        </div>
      ) : null}
    </div>
  );
}
