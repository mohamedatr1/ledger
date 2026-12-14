import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { getCustomer } from "@/server/customers";
import { can } from "@/lib/rbac";
import { ApiForm } from "@/components/ApiForm";
import { PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Edit customer" };

export default async function EditCustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "customers:write")) {
    return <div className="page"><PageHeader title="Edit customer" /><div className="alert alert-error">Your role cannot edit customers.</div></div>;
  }
  const { id } = await params;
  let data;
  try {
    data = await getCustomer(actor, id);
  } catch {
    notFound();
  }
  const customer = data.customer;
  return (
    <div className="page narrow">
      <PageHeader
        eyebrow="Receivables"
        title={`Edit ${customer.name}`}
        description="Financial history is immutable; profile changes are recorded in the audit log."
        actions={<Link className="btn btn-ghost" href={`/customers/${id}`}>Cancel</Link>}
      />
      <div className="panel">
        <div className="panel-body">
          <ApiForm
            endpoint={`/api/v1/customers/${id}`}
            method="PATCH"
            submitLabel="Save changes"
            redirectTo={`/customers/${id}`}
            successMessage="Customer updated."
          >
            <div className="form-grid">
              <div className="field full">
                <label htmlFor="name">Customer name</label>
                <input id="name" name="name" defaultValue={customer.name} required minLength={2} maxLength={160} />
              </div>
              <div className="field">
                <label htmlFor="email">Billing email</label>
                <input id="email" name="email" type="email" defaultValue={customer.email ?? ""} data-empty-null="true" />
              </div>
              <div className="field">
                <label htmlFor="phone">Phone</label>
                <input id="phone" name="phone" defaultValue={customer.phone ?? ""} data-empty-null="true" />
              </div>
              <div className="field">
                <label htmlFor="externalRef">External reference</label>
                <input id="externalRef" name="externalRef" defaultValue={customer.external_ref ?? ""} data-empty-null="true" />
              </div>
              <div className="field">
                <label htmlFor="status">Status</label>
                <select id="status" name="status" defaultValue={customer.status}>
                  <option value="active">Active</option>
                  <option value="archived">Archived</option>
                </select>
                <span className="hint">Customers with an outstanding balance cannot be archived.</span>
              </div>
              <div className="field full">
                <label htmlFor="billingAddress">Billing address</label>
                <textarea id="billingAddress" name="billingAddress" defaultValue={customer.billing_address ?? ""} data-empty-null="true" rows={3} />
              </div>
              <div className="field full">
                <label htmlFor="notes">Internal notes</label>
                <textarea id="notes" name="notes" defaultValue={customer.notes ?? ""} data-empty-null="true" rows={3} />
              </div>
            </div>
          </ApiForm>
        </div>
      </div>
    </div>
  );
}
