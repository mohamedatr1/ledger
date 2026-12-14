import { getCandidates, listStatementTransactions } from "@/server/reconciliation";
import { pageMeta, readPage, withAuth } from "@/server/http";

export const GET = withAuth({ capability: "reconciliation:read" }, async ({ req, actor }) => {
  const search = new URL(req.url).searchParams;
  const statementId = search.get("statementId");
  if (statementId) {
    return { data: await getCandidates(actor, statementId) };
  }
  const page = readPage(search);
  const result = await listStatementTransactions(actor, {
    status: search.get("status") ?? undefined,
    q: search.get("q") ?? undefined,
    from: search.get("from") ?? undefined,
    to: search.get("to") ?? undefined,
    importId: search.get("importId") ?? undefined,
    page: page.page,
    pageSize: page.pageSize,
  });
  return { data: result.rows, meta: pageMeta(page, result.total) };
});
