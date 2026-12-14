import { changeMemberRole, removeMember } from "@/server/orgs";
import { readJson, withAuth } from "@/server/http";
import { memberRoleSchema } from "@/server/schemas";

export const PATCH = withAuth({ capability: "members:manage" }, async ({ req, actor, params }) => {
  const body = await readJson(req, memberRoleSchema);
  await changeMemberRole(actor, params.id, body.role);
  return { data: { ok: true } };
});

export const DELETE = withAuth({ capability: "members:manage" }, async ({ actor, params }) => {
  await removeMember(actor, params.id);
  return { data: { ok: true } };
});
