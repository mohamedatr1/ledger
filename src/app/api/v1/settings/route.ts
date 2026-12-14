import { getOrganization, listAccounts, listMembers, parseSettings, updateOrganization } from "@/server/orgs";
import { can } from "@/lib/rbac";
import { readJson, withAuth } from "@/server/http";
import { settingsSchema } from "@/server/schemas";

export const GET = withAuth({ capability: "org:read" }, async ({ actor }) => {
  const org = await getOrganization(actor);
  const safeOrg = can(actor.role, "org:manage")
    ? org
    : (() => {
        const { webhook_secret: _secret, ...rest } = org;
        return rest;
      })();
  return {
    data: {
      organization: safeOrg,
      settings: parseSettings(org.settings_json),
      accounts: can(actor.role, "ledger:read") ? await listAccounts(actor) : [],
      members: can(actor.role, "members:manage") ? await listMembers(actor) : [],
    },
  };
});

export const PATCH = withAuth({ capability: "org:manage" }, async ({ req, actor }) => {
  const body = await readJson(req, settingsSchema);
  const org = await updateOrganization(actor, body);
  return { data: { organization: org, settings: parseSettings(org.settings_json) } };
});
