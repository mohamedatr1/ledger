import { getDb } from "@/db";
import { withAuth } from "@/server/http";
import { capabilitiesFor } from "@/lib/rbac";
import { listOrganizationsForUser } from "@/server/orgs";

export const GET = withAuth({}, async ({ actor }) => {
  const db = getDb();
  const org = await db
    .prepare("SELECT id, name, slug, base_currency, timezone, invoice_prefix, settings_json FROM organizations WHERE id = ?")
    .get(actor.orgId) as {
    id: string;
    name: string;
    slug: string;
    base_currency: string;
    timezone: string;
    invoice_prefix: string;
    settings_json: string;
  };
  return {
    data: {
      user: { id: actor.userId, name: actor.userName, email: actor.email },
      organization: { ...org, role: actor.role },
      organizations: (await listOrganizationsForUser(actor.userId)).map((o) => ({
        id: o.id,
        name: o.name,
        slug: o.slug,
        role: o.role,
      })),
      capabilities: capabilitiesFor(actor.role),
      csrfToken: actor.csrfToken,
    },
  };
});

