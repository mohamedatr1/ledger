import { createCustomer, listCustomers } from "@/server/customers";
import { pageMeta, readJson, readPage, withAuth } from "@/server/http";
import { customerSchema } from "@/server/schemas";
import { requireCapability } from "@/lib/actor";

export const GET = withAuth({ capability: "customers:read" }, async ({ req, actor }) => {
  const search = new URL(req.url).searchParams;
  const page = readPage(search);
  const result = await listCustomers(actor, {
    q: search.get("q") ?? undefined,
    status: search.get("status") ?? undefined,
    sort: search.get("sort") ?? undefined,
    page: page.page,
    pageSize: page.pageSize,
  });
  return { data: result.rows, meta: pageMeta(page, result.total) };
});

export const POST = withAuth({ capability: "customers:write", status: 201 }, async ({ req, actor }) => {
  requireCapability(actor, "customers:write");
  const body = await readJson(req, customerSchema);
  const customer = await createCustomer(actor, body);
  return { data: customer };
});
