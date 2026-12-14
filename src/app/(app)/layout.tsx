import { redirect } from "next/navigation";
import { getPageActor } from "@/server/auth";
import { listOrganizationsForUser } from "@/server/orgs";
import { openExceptionCounts } from "@/server/exceptions";
import { capabilitiesFor } from "@/lib/rbac";
import { Sidebar } from "@/components/Sidebar";
import { OrgSwitcher } from "@/components/OrgSwitcher";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await getPageActor();
  if (!actor) redirect("/login");
  const orgs = await listOrganizationsForUser(actor.userId);
  const exceptions = await openExceptionCounts(actor);
  const exceptionCount = Object.values(exceptions).reduce((a, b) => a + b, 0);

  return (
    <div className="shell">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <Sidebar
        user={{ name: actor.userName, email: actor.email, role: actor.role }}
        orgName={actor.orgName}
        exceptionCount={exceptionCount}
        capabilities={capabilitiesFor(actor.role)}
      />
      <div className="main">
        <div className="topbar">
          <div className="crumbs">
            <span>Operations</span>
            <span aria-hidden="true">/</span>
            <span style={{ color: "var(--ink)" }}>{actor.orgName}</span>
          </div>
          <div className="topbar-right">
            <OrgSwitcher
              orgs={orgs.map((o) => ({ id: o.id, name: o.name, role: o.role }))}
              currentOrgId={actor.orgId}
            />
            {process.env.LEDGER_DEMO_MODE === "true" ? <span className="badge badge-amber">Demo data</span> : null}
            <span className="badge badge-slate" style={{ textTransform: "capitalize" }}>{actor.role}</span>
          </div>
        </div>
        <main id="main-content" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}
