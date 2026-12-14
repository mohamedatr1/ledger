import { createOrganization, listOrganizationsForUser } from "@/server/orgs";
import { readJson, withAuth } from "@/server/http";
import { orgCreateSchema } from "@/server/schemas";

function publicOrg(org: {
  id: string;
  name: string;
  slug: string;
  base_currency: string;
  timezone: string;
  invoice_prefix: string;
  role: string;
  member_count: number;
}) {
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    baseCurrency: org.base_currency,
    timezone: org.timezone,
    invoicePrefix: org.invoice_prefix,
    role: org.role,
    memberCount: org.member_count,
  };
}

export const GET = withAuth({}, async ({ actor }) => {
  return { data: (await listOrganizationsForUser(actor.userId)).map(publicOrg) };
});

export const POST = withAuth({}, async ({ req, actor }) => {
  const body = await readJson(req, orgCreateSchema);
  const org = await createOrganization(body, actor.userId, actor.userName);
  return {
    data: publicOrg({
      ...org,
      role: "owner",
      member_count: 1,
    }),
  };
});
