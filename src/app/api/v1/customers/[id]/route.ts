import { getCustomer, updateCustomer } from "@/server/customers";
import { readJson, withAuth } from "@/server/http";
import { customerUpdateSchema } from "@/server/schemas";

export const GET = withAuth({ capability: "customers:read" }, async ({ actor, params }) => {
  return { data: await getCustomer(actor, params.id) };
});

export const PATCH = withAuth({ capability: "customers:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, customerUpdateSchema);
  const customer = updateCustomer(actor, params.id, body);
  return { data: customer };
});
