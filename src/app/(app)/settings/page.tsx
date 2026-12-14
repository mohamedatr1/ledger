import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { getOrganization, listAccounts, listMembers, parseSettings } from "@/server/orgs";
import { can } from "@/lib/rbac";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMinor } from "@/lib/money";
import { ApiForm } from "@/components/ApiForm";
import { ActionButton } from "@/components/ActionButton";
import { SettingsForm } from "@/components/SettingsForm";
import { CopyButton } from "@/components/PrintButton";
import { SecretValue } from "@/components/SecretValue";
import { Badge, PageHeader, StatusBadge } from "@/components/ui";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  if (!can(actor.role, "org:read")) {
    return <div className="page"><PageHeader title="Settings" /><div className="alert alert-error">Your role does not permit access to organization settings.</div></div>;
  }
  const org = await getOrganization(actor);
  const settings = parseSettings(org.settings_json);
  const canLedger = can(actor.role, "ledger:read");
  const accounts = canLedger ? await listAccounts(actor) : [];
  const members = can(actor.role, "members:manage") ? await listMembers(actor) : [];
  const manageOrg = can(actor.role, "org:manage");
  const manageMembers = can(actor.role, "members:manage");
  const webhookPath = `/api/v1/webhooks/payments/${org.slug}`;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Administration"
        title="Settings"
        description="Organization profile, access control, reconciliation policy, chart of accounts and integration configuration."
        actions={<Link className="btn" href="/organizations">Organizations</Link>}
      />

      <div className="stack">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Organization</h2>
              <div className="panel-note">Created {formatDate(org.created_at)} · functional currency {org.base_currency}</div>
            </div>
            <Badge tone="slate">{org.slug}</Badge>
          </div>
          <div className="panel-body">
            <SettingsForm
              organization={{ name: org.name, timezone: org.timezone, invoice_prefix: org.invoice_prefix }}
              settings={settings}
              disabled={!manageOrg}
            />
          </div>
        </section>

        {manageMembers ? (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Members & roles</h2>
              <div className="panel-note">Permissions are enforced server-side on every request</div>
            </div>
            <Badge tone="blue">{members.length} members</Badge>
          </div>
          <div className="panel-body flush">
            <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
              <table className="data">
                <thead><tr><th>Member</th><th>Role</th><th>Last sign-in</th><th className="actions">Actions</th></tr></thead>
                <tbody>
                  {members.map((member) => (
                    <tr key={member.id}>
                      <td>
                        <div className="cell-title">{member.name}</div>
                        <div className="cell-sub">{member.email}</div>
                      </td>
                      <td>
                        {manageMembers ? (
                          <ApiForm
                            endpoint={`/api/v1/members/${member.user_id}`}
                            method="PATCH"
                            submitLabel="Update"
                            submitVariant="default"
                            successMessage="Role updated."
                            className="compact-form"
                          >
                            <select name="role" defaultValue={member.role} aria-label={`Role for ${member.name}`}>
                              <option value="owner">Owner</option>
                              <option value="admin">Admin</option>
                              <option value="controller">Controller</option>
                              <option value="analyst">Analyst</option>
                              <option value="viewer">Viewer</option>
                            </select>
                          </ApiForm>
                        ) : (
                          <StatusBadge status={member.role} label={member.role} />
                        )}
                      </td>
                      <td className="small faint">{member.last_login_at ? formatDateTime(member.last_login_at) : "Never"}</td>
                      <td className="actions">
                        {manageMembers && member.user_id !== actor.userId ? (
                          <ActionButton
                            endpoint={`/api/v1/members/${member.user_id}`}
                            method="DELETE"
                            label="Remove"
                            variant="danger"
                            small
                            confirmMessage={`Remove ${member.name} from this organization?`}
                            doneMessage="Member removed."
                          />
                        ) : (
                          <span className="tiny faint">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {manageMembers ? (
            <div className="panel-body" style={{ borderTop: "1px solid var(--line)" }}>
              <h3 className="form-section-label" style={{ marginTop: 0 }}>Add a member</h3>
              <ApiForm
                endpoint="/api/v1/members"
                submitLabel="Add member"
                successMessage="Membership added."
                resetOnSuccess
              >
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="member-email">Email</label>
                    <input id="member-email" name="email" type="email" required placeholder="colleague@company.com" />
                  </div>
                  <div className="field">
                    <label htmlFor="member-name">Name</label>
                    <input id="member-name" name="name" placeholder="Full name" />
                  </div>
                  <div className="field">
                    <label htmlFor="member-password">Temporary password</label>
                    <input id="member-password" name="password" type="password" minLength={10} placeholder="Only for a new user" />
                    <span className="hint">Required when the email does not already have a Ledger account.</span>
                  </div>
                  <div className="field">
                    <label htmlFor="member-role">Role</label>
                    <select id="member-role" name="role" defaultValue="viewer">
                      <option value="admin">Admin</option>
                      <option value="controller">Controller</option>
                      <option value="analyst">Analyst</option>
                      <option value="viewer">Viewer</option>
                      <option value="owner">Owner</option>
                    </select>
                  </div>
                </div>
              </ApiForm>
            </div>
          ) : null}
        </section>
        ) : null}

        {canLedger ? (
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Chart of accounts</h2>
            <span className="panel-note">System accounts used by posting rules</span>
          </div>
          <div className="panel-body flush">
            <div className="table-wrap" style={{ border: 0, borderRadius: 0 }}>
              <table className="data">
                <thead><tr><th>Code</th><th>Account</th><th>Type</th><th>Normal balance</th><th className="num">Debits</th><th className="num">Credits</th></tr></thead>
                <tbody>
                  {accounts.map((account) => (
                    <tr key={account.account_id}>
                      <td className="mono">{account.code}</td>
                      <td className="cell-title">{account.name}</td>
                      <td className="small faint">{account.type}</td>
                      <td className="small">{account.normal_balance}</td>
                      <td className="num">{formatMinor(account.debit_minor, org.base_currency)}</td>
                      <td className="num">{formatMinor(account.credit_minor, org.base_currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="panel-foot">
            <span>Posted amounts only · {org.base_currency}</span>
            <Link href="/reports?report=trial-balance">Open trial balance</Link>
          </div>
        </section>
        ) : null}

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Payment provider webhook</h2>
              <div className="panel-note">A local adapter is implemented; no live provider account is connected.</div>
            </div>
            <CopyButton value={webhookPath} label="Copy path" />
          </div>
          <div className="panel-body">
            <div className="kv-grid">
              <div><div className="k">Endpoint</div><div className="v mono">POST {webhookPath}</div></div>
              <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                <div className="k">Organization signing secret</div>
                <div className="v" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", minWidth: 0 }}>
                  {manageOrg ? (
                    <SecretValue value={org.webhook_secret} />
                  ) : (
                    <span className="muted">Visible to owners and admins only</span>
                  )}
                </div>
              </div>
              <div><div className="k">Signature header</div><div className="v mono">x-ledger-signature: v1=&lt;hex&gt;</div></div>
              <div><div className="k">Timestamp header</div><div className="v mono">x-ledger-timestamp: &lt;unix seconds&gt;</div></div>
            </div>
            {manageOrg ? (
              <div className="form-actions" style={{ marginTop: 10 }}>
                <ActionButton
                  endpoint="/api/v1/settings/webhook-secret"
                  label="Rotate signing secret"
                  variant="danger"
                  confirmMessage="Rotate the webhook signing secret? Existing provider integrations will fail until they are updated."
                  doneMessage="Signing secret rotated."
                />
                <span className="hint">The secret is scoped to this organization. Rotation is audited.</span>
              </div>
            ) : null}
            <p className="small muted" style={{ marginTop: 12 }}>
              The signature is <span className="mono">HMAC-SHA256(secret, &quot;&lt;timestamp&gt;.&lt;org slug&gt;.&lt;raw body&gt;&quot;)</span>.
              Timestamps outside five minutes are rejected. Event ids are unique per organization, so replaying the same
              event returns a duplicate acknowledgement without creating another payment.
            </p>
            <pre className="code-block" style={{ marginTop: 12 }}>{`{
  "eventId": "evt_2026_0001",
  "type": "payment.succeeded",
  "provider": "sandboxpay",
  "data": {
    "transactionId": "txn_88421",
    "amount": "1250.00",
    "currency": "USD",
    "method": "card",
    "receivedAt": "2026-04-02",
    "reference": "REF-1001",
    "customerEmail": "billing@meridian-health.test"
  }
}`}</pre>
            <p className="tiny faint" style={{ marginTop: 10 }}>
              Supported events: <span className="mono">payment.succeeded</span> and{" "}
              <span className="mono">payment.refunded</span>. Refunds are only allowed from unapplied funds. Card data
              is never accepted or stored — only provider transaction identifiers.
            </p>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head"><h2 className="panel-title">Operating constraints</h2></div>
          <div className="panel-body">
            <div className="grid-2">
              <div>
                <div className="strong small">Single functional currency</div>
                <p className="small muted" style={{ marginTop: 4 }}>
                  Each organization keeps its books in <strong>{org.base_currency}</strong>. Documents in another
                  currency are rejected rather than silently converted. No FX gain/loss model is implemented.
                </p>
              </div>
              <div>
                <div className="strong small">SQLite deployment</div>
                <p className="small muted" style={{ marginTop: 4 }}>
                  WAL mode with immediate write transactions serialises financial writes. Suitable for a single
                  application instance; see the operations guide for the PostgreSQL migration path.
                </p>
              </div>
              <div>
                <div className="strong small">UTC boundaries</div>
                <p className="small muted" style={{ marginTop: 4 }}>
                  Dates are stored as ISO calendar dates and timestamps in UTC. Report ranges are inclusive UTC dates.
                  The organization timezone is informational.
                </p>
              </div>
              <div>
                <div className="strong small">No card data</div>
                <p className="small muted" style={{ marginTop: 4 }}>
                  Only external transaction identifiers and provider references are stored. There is no PAN, CVV or
                  bank credential in the schema.
                </p>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
