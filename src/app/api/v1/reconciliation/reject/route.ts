import { rejectReconciliation } from "@/server/reconciliation";
import { readJson, withAuth } from "@/server/http";
import { rejectMatchSchema } from "@/server/schemas";

export const POST = withAuth({ capability: "reconciliation:write" }, async ({ req, actor }) => {
  const body = await readJson(req, rejectMatchSchema);
  return {
    data: await rejectReconciliation(actor, body.statementTransactionId, body.notes, body.score ?? 0),
  };
});
