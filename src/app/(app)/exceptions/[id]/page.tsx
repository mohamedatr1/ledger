import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { getException, type ExceptionRow } from "@/server/exceptions";
import { listMembers } from "@/server/orgs";
import { can } from "@/lib/rbac";
import { formatDateTime, humanize } from "@/lib/format";
import { ApiForm } from "@/components/ApiForm";
import { Badge, KeyValue, PageHeader, StatusBadge } from "@/components/ui";

export const metadata: Metadata = { title: "Exception" };
export const dynamic = "force-dynamic";

const NEXT_STATUSES: Record<string, string[]> = {
  open: ["open", "in_review", "resolved", "dismissed"],
  in_review: ["in_review", "open", "resolved", "dismissed"],
  resolved: ["resolved"],
  dismissed: ["dismissed"],
};

function subjectHref(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  switch (type) {
    case "statement_transaction": return `/reconciliation?txn=${id}`;
    case "payment": return `/payments/${id}`;
    case "invoice": return `/invoices/${id}`;
    case "customer": return `/customers/${id}`;
    case "statement_import": return `/imports/${id}`;
    default: return null;
  }
}

export default async function ExceptionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  const { id } = await params;
  let data;
  try {
    data = await getException(actor, id);
  } catch {
    notFound();
  }
  const exception = data.exception as ExceptionRow & { assignee_name: string | null; created_by_name: string };
  const comments = data.comments as Array<{
    id: string;
    kind: string;
    body: string;
    author_name: string;
    created_at: string;
  }>;
  const members = await listMembers(actor);
  const writable = can(actor.role, "exceptions:write");
  const terminal = exception.status === "resolved" || exception.status === "dismissed";
  const href = subjectHref(exception.subject_type, exception.subject_id);

  return (
    <div className="page">
      <PageHeader
        eyebrow={`Governance / ${humanize(exception.type)}`}
        title={exception.title}
        description={
          <>
            Opened {formatDateTime(exception.created_at)} by {exception.created_by_name} ·{" "}
            <StatusBadge status={exception.status} /> · <Badge tone={exception.severity === "critical" ? "red" : exception.severity === "high" ? "amber" : "blue"}>{exception.severity}</Badge>
          </>
        }
        actions={<Link className="btn btn-ghost" href="/exceptions">Back to queue</Link>}
      />

      <div className="split">
        <div className="stack">
          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Description</h2></div>
            <div className="panel-body">
              <p style={{ whiteSpace: "pre-wrap" }}>{exception.description}</p>
              {href ? (
                <div className="form-actions">
                  <Link className="btn btn-sm" href={href}>Open related record</Link>
                </div>
              ) : null}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Review history</h2>
              <span className="panel-note">{comments.length} entries</span>
            </div>
            <div className="panel-body">
              {comments.length === 0 ? (
                <p className="small muted">No comments yet.</p>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {comments.map((comment) => (
                    <div className={`message ${comment.kind}`} key={comment.id}>
                      <div className="message-head">
                        <span>{comment.author_name} · {humanize(comment.kind)}</span>
                        <time dateTime={comment.created_at}>{formatDateTime(comment.created_at)}</time>
                      </div>
                      <div style={{ whiteSpace: "pre-wrap" }}>{comment.body}</div>
                    </div>
                  ))}
                </div>
              )}
              {writable ? (
                <>
                  <div className="divider" />
                  <ApiForm
                    endpoint={`/api/v1/exceptions/${exception.id}/comments`}
                    submitLabel="Add comment"
                    successMessage="Comment added."
                    resetOnSuccess
                  >
                    <div className="field">
                      <label htmlFor="comment-body">Comment</label>
                      <textarea id="comment-body" name="body" required minLength={2} rows={3} placeholder="Add evidence, decisions or next steps" />
                    </div>
                  </ApiForm>
                </>
              ) : null}
            </div>
          </section>
        </div>

        <div className="stack">
          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Record</h2></div>
            <div className="panel-body">
              <KeyValue
                rows={[
                  { k: "Type", v: humanize(exception.type) },
                  { k: "Severity", v: <Badge tone={exception.severity === "critical" ? "red" : exception.severity === "high" ? "amber" : "blue"}>{exception.severity}</Badge> },
                  { k: "Status", v: <StatusBadge status={exception.status} /> },
                  { k: "Owner", v: exception.assignee_name ?? "Unassigned" },
                  { k: "Opened", v: formatDateTime(exception.created_at) },
                  { k: "Updated", v: formatDateTime(exception.updated_at) },
                  { k: "Resolved", v: exception.resolved_at ? formatDateTime(exception.resolved_at) : "—" },
                  { k: "Related", v: exception.subject_id ? <span className="mono tiny">{exception.subject_type} · {exception.subject_id}</span> : "—" },
                ]}
              />
              {exception.resolution_note ? (
                <div className="alert alert-success" style={{ marginTop: 12 }}>
                  <div>
                    <div className="alert-title">Resolution</div>
                    {exception.resolution_note}
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          {writable ? (
            <section className="panel">
              <div className="panel-head"><h2 className="panel-title">Update</h2></div>
              <div className="panel-body">
                {terminal ? (
                  <p className="small muted">
                    Resolved and dismissed exceptions are final. Open a new exception if the issue recurs; the
                    history of this decision remains intact.
                  </p>
                ) : (
                  <ApiForm
                    endpoint={`/api/v1/exceptions/${exception.id}`}
                    method="PATCH"
                    submitLabel="Save update"
                    successMessage="Exception updated."
                  >
                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="status">Status</label>
                        <select id="status" name="status" defaultValue={exception.status}>
                          {(NEXT_STATUSES[exception.status] ?? [exception.status]).map((status) => (
                            <option key={status} value={status}>{humanize(status)}</option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="severity">Severity</label>
                        <select id="severity" name="severity" defaultValue={exception.severity}>
                          <option value="low">Low</option>
                          <option value="medium">Medium</option>
                          <option value="high">High</option>
                          <option value="critical">Critical</option>
                        </select>
                      </div>
                      <div className="field full">
                        <label htmlFor="assigneeUserId">Owner</label>
                        <select id="assigneeUserId" name="assigneeUserId" defaultValue={exception.assignee_user_id ?? ""} data-empty-null="true">
                          <option value="">Unassigned</option>
                          {members.map((member) => (
                            <option key={member.user_id} value={member.user_id}>{member.name} · {member.role}</option>
                          ))}
                        </select>
                      </div>
                      <div className="field full">
                        <label htmlFor="comment">Comment</label>
                        <textarea id="comment" name="comment" rows={2} placeholder="Optional note recorded with this update" />
                      </div>
                      <div className="field full">
                        <label htmlFor="resolutionNote">Resolution note</label>
                        <textarea id="resolutionNote" name="resolutionNote" rows={2} placeholder="Required when resolving or dismissing" />
                      </div>
                    </div>
                  </ApiForm>
                )}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
