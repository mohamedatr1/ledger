import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { can } from "@/lib/rbac";
import { ImportUploadForm } from "@/components/ImportUploadForm";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Import statement" };

export default async function NewImportPage() {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "imports:write")) {
    return <div className="page"><PageHeader title="Import statement" /><div className="alert alert-error">Your role cannot import statements.</div></div>;
  }
  return (
    <div className="page narrow">
      <PageHeader
        eyebrow="Cash operations"
        title="Import a bank statement"
        description="Upload the CSV exported from your bank. Nothing is written to the ledger or reconciliation queue until you review the preview and confirm."
        actions={<Link className="btn btn-ghost" href="/imports">Cancel</Link>}
      />
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">1. Upload</h2>
          <span className="panel-note">File-based integration · no bank credentials requested</span>
        </div>
        <div className="panel-body">
          <ImportUploadForm />
        </div>
      </div>
      <div className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head"><h2 className="panel-title">What happens next</h2></div>
        <div className="panel-body">
          <ol className="small" style={{ color: "var(--ink-soft)", paddingLeft: 20, margin: 0, lineHeight: 1.9 }}>
            <li>Format, encoding and row limits are validated.</li>
            <li>Columns are detected; you can remap date, description, amount, reference and counterparty.</li>
            <li>Each row is parsed to exact minor units, using the organization currency {actor.baseCurrency}.</li>
            <li>Duplicates are flagged against previously imported transactions.</li>
            <li>You confirm the preview — then statement transactions become eligible for reconciliation.</li>
          </ol>
          <div className="callout info" style={{ marginTop: 14 }}>
            A successful import creates <strong>statement transactions</strong>, not payments. Payments are recorded
            separately (manually, by provider webhook, or from an unmatched statement inflow) and then matched.
          </div>
        </div>
      </div>
    </div>
  );
}
