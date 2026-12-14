import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import {
  getCandidates,
  listStatementTransactions,
  reconciliationSummary,
  type CandidateSet,
  type StatementRow,
} from "@/server/reconciliation";
import { getOrganization, parseSettings } from "@/server/orgs";
import { can } from "@/lib/rbac";
import { formatDate } from "@/lib/format";
import { formatMinor } from "@/lib/money";
import { EmptyState, Money, PageHeader, Pagination, Stat, StatusBadge, Tabs } from "@/components/ui";
import { ReconcilePanel } from "@/components/ReconcilePanel";
import { ActionButton } from "@/components/ActionButton";
import { one, pageFrom, type SearchParams } from "@/lib/params";

export const metadata: Metadata = { title: "Reconciliation" };
export const dynamic = "force-dynamic";

export default async function ReconciliationPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "reconciliation:read")) {
    return <div className="page"><PageHeader title="Reconciliation" /><div className="alert alert-error">Your role does not permit access to reconciliation.</div></div>;
  }
  const sp = await searchParams;
  const { page, pageSize } = pageFrom(sp);
  const statusParam = one(sp.status) ?? "unmatched";
  const status = statusParam === "all" ? undefined : statusParam;
  const importId = one(sp.importId);
  const q = one(sp.q) ?? "";
  const summary = await reconciliationSummary(actor);
  const settings = parseSettings((await getOrganization(actor)).settings_json);
  const list = await listStatementTransactions(actor, {
    status,
    importId: importId || undefined,
    q: q || undefined,
    page,
    pageSize,
  });
  const rows = list.rows as Array<StatementRow & { candidate_hint: number }>;
  const preferred =
    rows.find((row) => row.status === "unmatched" && row.amount_minor > 0 && row.candidate_hint > 0) ??
    rows.find((row) => row.amount_minor > 0) ??
    rows[0];
  const explicitTxn = one(sp.txn);
  const selectedId = explicitTxn ?? preferred?.id;

  // Canonicalise the selection in the URL so an action (confirm, reject,
  // unreconcile) keeps the reviewed transaction on screen after refresh.
  if (!explicitTxn && selectedId) {
    const canonical = new URLSearchParams();
    if (statusParam !== "unmatched") canonical.set("status", statusParam);
    if (importId) canonical.set("importId", importId);
    if (q) canonical.set("q", q);
    if (page > 1) canonical.set("page", String(page));
    canonical.set("txn", selectedId);
    redirect(`/reconciliation?${canonical.toString()}`);
  }

  let candidates: CandidateSet | null = null;
  if (selectedId) {
    try {
      candidates = await getCandidates(actor, selectedId);
    } catch {
      candidates = null;
    }
  }
  const writable = can(actor.role, "reconciliation:write");
  const currency = actor.baseCurrency;

  const buildHref = (overrides: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    if (statusParam !== "unmatched") next.set("status", statusParam);
    if (importId) next.set("importId", importId);
    if (q) next.set("q", q);
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) next.delete(key);
      else next.set(key, value);
    }
    const qs = next.toString();
    return `/reconciliation${qs ? `?${qs}` : ""}`;
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="Cash operations"
        title="Reconciliation workbench"
        description="Match imported bank transactions to recorded payments. Scores explain the evidence; confirmation is a human decision unless the organization has explicitly enabled the auto-match policy."
        actions={
          <>
            {writable && settings.autoReconcileEnabled ? (
              <ActionButton
                endpoint="/api/v1/reconciliation/auto"
                label="Run auto-match"
                confirmMessage="Run the automatic reconciliation policy? Only exact-amount, reference-backed, unambiguous matches will be confirmed."
                doneMessage="Auto-match completed."
                variant="primary"
              />
            ) : (
              <span className="badge badge-slate">Manual confirmation policy</span>
            )}
            <Link className="btn" href="/imports">Imports</Link>
          </>
        }
      />

      <div className="stat-grid">
        <Stat
          label="Unmatched transactions"
          value={summary.unmatchedCount}
          foot={<><Money minor={summary.unmatchedValue} currency={currency} /> statement value</>}
          tone={summary.unmatchedCount > 0 ? "negative" : undefined}
        />
        <Stat label="Matched" value={summary.matchedCount} foot={<><Money minor={summary.matchedValue} currency={currency} /> reconciled</>} />
        <Stat label="Match rate · 30 days" value={`${summary.matchRate}%`} foot={`${formatDate(summary.windowStart)} — ${formatDate(summary.windowEnd)}`} />
        <Stat label="Duplicate rows flagged" value={summary.duplicateCount} foot="never imported silently" />
      </div>

      <Tabs
        label="Statement status"
        items={[
          { href: buildHref({ status: undefined, txn: undefined, page: undefined }), label: "Unmatched", count: summary.unmatchedCount, active: statusParam === "unmatched" },
          { href: buildHref({ status: "matched", txn: undefined, page: undefined }), label: "Matched", count: summary.matchedCount, active: statusParam === "matched" },
          { href: buildHref({ status: "all", txn: undefined, page: undefined }), label: "All", active: statusParam === "all" },
        ]}
      />

      <div className="recon-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Statement queue</h2>
              <div className="panel-note">{list.total} transaction(s){importId ? " from this import" : ""}</div>
            </div>
            <form method="get" action="/reconciliation" className="row">
              {statusParam !== "unmatched" ? <input type="hidden" name="status" value={statusParam} /> : null}
              {importId ? <input type="hidden" name="importId" value={importId} /> : null}
              <label className="visually-hidden" htmlFor="q">Search statement</label>
              <input id="q" className="input" name="q" defaultValue={q} placeholder="Description or reference" style={{ width: 190, padding: "5px 8px" }} />
              <button className="btn btn-sm" type="submit">Search</button>
            </form>
          </div>
          {rows.length === 0 ? (
            <EmptyState
              title="Nothing in this queue"
              text={statusParam === "unmatched" ? "Every statement transaction has been reviewed. Import a new statement when one is available." : "No transactions match this view."}
              mark="✓"
            />
          ) : (
            <div className="txn-list">
              {rows.map((row) => {
                const active = row.id === selectedId;
                return (
                  <Link
                    key={row.id}
                    href={buildHref({ txn: row.id, page: undefined })}
                    className={`txn-item ${active ? "selected" : ""}`}
                    aria-current={active ? "true" : undefined}
                  >
                    <div>
                      <div className="txn-date">{formatDate(row.txn_date)}</div>
                      <div className="txn-meta" title={row.import_filename}>Imported</div>
                    </div>
                    <div>
                      <div className="txn-desc">{row.description}</div>
                      <div className="txn-meta">
                        {row.external_ref ?? "no reference"}
                        {row.counterparty ? ` · ${row.counterparty}` : ""}
                        {row.status === "matched" ? " · matched" : ""}
                      </div>
                    </div>
                    <div>
                      <div className={`txn-amount ${row.amount_minor >= 0 ? "positive" : "negative"}`}>
                        {formatMinor(row.amount_minor, row.currency)}
                      </div>
                      <div className="txn-meta" style={{ textAlign: "right" }}>
                        {row.status === "unmatched" && row.candidate_hint > 0
                          ? `${row.candidate_hint} possible`
                          : row.status}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
          <Pagination
            path="/reconciliation"
            params={{
              status: statusParam !== "unmatched" ? statusParam : undefined,
              importId,
              q: q || undefined,
              pageSize: String(pageSize),
            }}
            page={page}
            totalPages={Math.max(1, Math.ceil(list.total / pageSize))}
            total={list.total}
          />
        </section>

        <div>
          {candidates ? (
            <ReconcilePanel data={candidates as CandidateSet} canWrite={writable} />
          ) : (
            <section className="panel">
              <div className="panel-body">
                <EmptyState
                  title="Select a transaction"
                  text="Choose a statement transaction to see scored candidates and the evidence behind each suggestion."
                  mark="→"
                />
              </div>
            </section>
          )}
        </div>
      </div>

      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head">
          <h2 className="panel-title">How matching works</h2>
          <span className="panel-note">Algorithm {`ledger-recon-v1`}</span>
        </div>
        <div className="panel-body">
          <div className="grid-3">
            <div>
              <div className="strong small">Evidence, not proof</div>
              <p className="small muted" style={{ marginTop: 4 }}>
                Scores combine exact/partial amount, date distance, reference tokens, customer name and duplicate
                risk. The explanation is stored on confirmation.
              </p>
            </div>
            <div>
              <div className="strong small">Exact-sum rule</div>
              <p className="small muted" style={{ marginTop: 4 }}>
                A confirmed reconciliation must sum exactly to the statement amount. Use a split when several
                payments compose the deposit.
              </p>
            </div>
            <div>
              <div className="strong small">One match per transaction</div>
              <p className="small muted" style={{ marginTop: 4 }}>
                The database enforces a single confirmed reconciliation per statement transaction. Undoing it keeps
                the full decision history.
              </p>
            </div>
          </div>
        </div>
      </section>
      <span className="visually-hidden">{summary.excludedCount} excluded transactions; {settings.dateToleranceDays} day tolerance</span>
    </div>
  );
}
