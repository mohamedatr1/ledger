import { reportData, resolveRange, type ReportKey } from "@/server/reports";
import { withAuth } from "@/server/http";
import { validation } from "@/lib/errors";

const KEYS: ReportKey[] = [
  "collections",
  "aging",
  "overdue",
  "reconciliation",
  "unallocated",
  "activity",
  "payment-mix",
  "trial-balance",
  "customers",
];

export const GET = withAuth({ capability: "reports:read" }, async ({ req, actor, params }) => {
  const key = params.key as ReportKey;
  if (!KEYS.includes(key)) throw validation("Unknown report");
  const search = new URL(req.url).searchParams;
  const range = resolveRange(search.get("from"), search.get("to"));
  return { data: await reportData(actor, key, range) };
});
