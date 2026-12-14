import { createException, listExceptions } from "@/server/exceptions";
import { pageMeta, readJson, readPage, withAuth } from "@/server/http";
import { exceptionCreateSchema } from "@/server/schemas";

export const GET = withAuth({ capability: "exceptions:read" }, async ({ req, actor }) => {
  const search = new URL(req.url).searchParams;
  const page = readPage(search);
  const result = await listExceptions(actor, {
    status: search.get("status") ?? undefined,
    type: search.get("type") ?? undefined,
    severity: search.get("severity") ?? undefined,
    assignee: search.get("assignee") ?? undefined,
    q: search.get("q") ?? undefined,
    page: page.page,
    pageSize: page.pageSize,
  });
  return { data: result.rows, meta: { ...pageMeta(page, result.total), counts: result.counts } };
});

export const POST = withAuth({ capability: "exceptions:write", status: 201 }, async ({ req, actor }) => {
  const body = await readJson(req, exceptionCreateSchema);
  const id = await createException(actor, body);
  return { data: { id } };
});
