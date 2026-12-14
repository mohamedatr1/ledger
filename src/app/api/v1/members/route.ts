import { inviteMember, listMembers } from "@/server/orgs";
import { readJson, withAuth } from "@/server/http";
import { memberInviteSchema } from "@/server/schemas";

export const GET = withAuth({ capability: "members:manage" }, async ({ actor }) => {
  return { data: await listMembers(actor) };
});

export const POST = withAuth({ capability: "members:manage", status: 201 }, async ({ req, actor }) => {
  const body = await readJson(req, memberInviteSchema);
  return { data: await inviteMember(actor, { ...body, name: body.name ?? body.email }) };
});
