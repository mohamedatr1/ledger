import { switchOrg } from "@/server/auth";
import { readJson, withAuth } from "@/server/http";
import { switchOrgSchema } from "@/server/schemas";

export const POST = withAuth({}, async ({ req, actor }) => {
  const body = await readJson(req, switchOrgSchema);
  await switchOrg(actor, body.orgId);
  return { data: { ok: true, orgId: body.orgId } };
});
