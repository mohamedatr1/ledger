import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { listMembers } from "@/server/orgs";
import { can } from "@/lib/rbac";
import { ApiForm } from "@/components/ApiForm";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Open exception" };

export default async function NewExceptionPage() {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "exceptions:write")) {
    return <div className="page"><PageHeader title="Open exception" /><div className="alert alert-error">Your role cannot open exceptions.</div></div>;
  }
  const members = await listMembers(actor);
  return (
    <div className="page narrow">
      <PageHeader
        eyebrow="Governance"
        title="Open an exception"
        description="Use exceptions for anything that needs a named owner and a resolution record — not as a substitute for reconciliation evidence."
        actions={<Link className="btn btn-ghost" href="/exceptions">Cancel</Link>}
      />
      <div className="panel">
        <div className="panel-body">
          <ApiForm
            endpoint="/api/v1/exceptions"
            submitLabel="Open exception"
            redirectTo="/exceptions/{id}"
          >
            <div className="form-grid">
              <div className="field">
                <label htmlFor="type">Type</label>
                <select id="type" name="type" required defaultValue="unmatched_transaction">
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
              <div className="field">
                <label htmlFor="severity">Severity</label>
                <select id="severity" name="severity" required defaultValue="medium">
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
              <div className="field full">
                <label htmlFor="title">Title</label>
                <input id="title" name="title" required minLength={3} maxLength={200} placeholder="Short, specific summary" />
              </div>
              <div className="field full">
                <label htmlFor="description">Description</label>
                <textarea id="description" name="description" required minLength={3} rows={5} placeholder="What happened, what evidence exists, what decision is needed" />
              </div>
              <div className="field">
                <label htmlFor="assigneeUserId">Assign to</label>
                <select id="assigneeUserId" name="assigneeUserId" defaultValue="">
                  <option value="">Unassigned</option>
                  {members.map((member) => (
                    <option key={member.user_id} value={member.user_id}>{member.name} · {member.role}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="subjectType">Related record type</label>
                <select id="subjectType" name="subjectType" defaultValue="">
                  <option value="">None</option>
                  <option value="statement_transaction">Statement transaction</option>
                  <option value="payment">Payment</option>
                  <option value="invoice">Invoice</option>
                  <option value="customer">Customer</option>
                  <option value="statement_import">Import</option>
                </select>
              </div>
              <div className="field full">
                <label htmlFor="subjectId">Related record id</label>
                <input id="subjectId" name="subjectId" placeholder="Optional record identifier" />
              </div>
            </div>
          </ApiForm>
        </div>
      </div>
    </div>
  );
}
