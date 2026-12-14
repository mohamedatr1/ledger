import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { listOrganizationsForUser } from "@/server/orgs";
import { CURRENCIES, isSupportedCurrency } from "@/lib/money";
import { formatDate } from "@/lib/format";
import { ApiForm } from "@/components/ApiForm";
import { Badge, PageHeader, StatusBadge } from "@/components/ui";

export const metadata: Metadata = { title: "Organizations" };
export const dynamic = "force-dynamic";

export default async function OrganizationsPage() {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  const orgs = await listOrganizationsForUser(actor.userId);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Administration"
        title="Organizations"
        description="Each organization is an isolated financial tenant: customers, invoices, payments, statements, journals and audit history never cross the boundary."
      />

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Your organizations</h2>
            <Badge tone="blue">{orgs.length}</Badge>
          </div>
          <div className="panel-body flush">
            <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
              <table className="data">
                <thead><tr><th>Organization</th><th>Your role</th><th>Members</th><th className="actions">Session</th></tr></thead>
                <tbody>
                  {orgs.map((org) => (
                    <tr key={org.id}>
                      <td>
                        <div className="cell-title">{org.name}</div>
                        <div className="cell-sub mono">{org.slug} · {org.base_currency} · created {formatDate(org.created_at)}</div>
                      </td>
                      <td><StatusBadge status={org.role} label={org.role} /></td>
                      <td className="num">{org.member_count}</td>
                      <td className="actions">
                        {org.id === actor.orgId ? (
                          <span className="badge badge-green">current</span>
                        ) : (
                          <ApiForm
                            endpoint="/api/v1/session/org"
                            submitLabel="Switch"
                            submitVariant="default"
                            successMessage="Switched."
                            redirectTo="/"
                            extra={{ orgId: org.id }}
                          >
                            <span className="visually-hidden">Switch to {org.name}</span>
                          </ApiForm>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Create an organization</h2>
            <span className="panel-note">You become its owner</span>
          </div>
          <div className="panel-body">
            <ApiForm
              endpoint="/api/v1/organizations"
              submitLabel="Create organization"
              successMessage="Organization created. Switch to it from the list."
              resetOnSuccess
            >
              <div className="form-grid">
                <div className="field full">
                  <label htmlFor="org-name">Name</label>
                  <input id="org-name" name="name" required minLength={2} placeholder="e.g. Harbor Logistics" />
                </div>
                <div className="field">
                  <label htmlFor="org-currency">Functional currency</label>
                  <select id="org-currency" name="baseCurrency" defaultValue="USD" required>
                    {Object.values(CURRENCIES)
                      .filter((c) => isSupportedCurrency(c.code))
                      .sort((a, b) => a.code.localeCompare(b.code))
                      .map((currency) => (
                        <option key={currency.code} value={currency.code}>
                          {currency.code} — {currency.name} ({currency.exponent} dp)
                        </option>
                      ))}
                  </select>
                  <span className="hint">Cannot be changed after financial records exist.</span>
                </div>
                <div className="field">
                  <label htmlFor="org-timezone">Timezone</label>
                  <input id="org-timezone" name="timezone" defaultValue="UTC" placeholder="UTC" />
                </div>
                <div className="field full">
                  <label htmlFor="org-prefix">Invoice prefix</label>
                  <input id="org-prefix" name="invoicePrefix" defaultValue="INV" maxLength={8} />
                </div>
              </div>
            </ApiForm>
          </div>
        </section>
      </div>

      <div className="callout info" style={{ marginTop: 18 }}>
        <strong>Tenant isolation:</strong> every data-access query filters on the session&apos;s active organization.
        Record lookups also include the organization id, so guessing another tenant&apos;s identifier returns “not
        found” rather than leaking its existence. Cross-entity database triggers reject mismatched organization ids.
      </div>
    </div>
  );
}
