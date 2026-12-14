import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { can } from "@/lib/rbac";
import { ApiForm } from "@/components/ApiForm";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "New customer" };

export default async function NewCustomerPage() {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "customers:write")) {
    return <div className="page"><PageHeader title="New customer" /><div className="alert alert-error">Your role cannot create customers.</div></div>;
  }
  return (
    <div className="page narrow">
      <PageHeader
        eyebrow="Receivables"
        title="New customer"
        description="Create an account profile. External references are unique within this organization and can be used for matching imported payments."
        actions={<Link className="btn btn-ghost" href="/customers">Cancel</Link>}
      />
      <div className="panel">
        <div className="panel-body">
          <ApiForm
            endpoint="/api/v1/customers"
            submitLabel="Create customer"
            redirectTo="/customers/{id}"
          >
            <div className="form-grid">
              <div className="field full">
                <label htmlFor="name">Customer name</label>
                <input id="name" name="name" required minLength={2} maxLength={160} placeholder="e.g. Meridian Health" />
              </div>
              <div className="field">
                <label htmlFor="email">Billing email</label>
                <input id="email" name="email" type="email" data-empty-null="true" placeholder="billing@customer.com" />
              </div>
              <div className="field">
                <label htmlFor="phone">Phone</label>
                <input id="phone" name="phone" data-empty-null="true" placeholder="+1 555 010 2000" />
              </div>
              <div className="field">
                <label htmlFor="externalRef">External reference</label>
                <input id="externalRef" name="externalRef" data-empty-null="true" placeholder="ERP customer id" />
                <span className="hint">Unique per organization. Used to connect bank descriptions.</span>
              </div>
              <div className="field full">
                <label htmlFor="billingAddress">Billing address</label>
                <textarea id="billingAddress" name="billingAddress" data-empty-null="true" rows={3} />
              </div>
              <div className="field full">
                <label htmlFor="notes">Internal notes</label>
                <textarea id="notes" name="notes" data-empty-null="true" rows={3} placeholder="Payment terms, relationship notes, remittance preferences" />
              </div>
            </div>
          </ApiForm>
        </div>
      </div>
    </div>
  );
}
