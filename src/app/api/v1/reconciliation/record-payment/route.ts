import { recordPaymentFromStatement } from "@/server/reconciliation";
import { readJson, withAuth } from "@/server/http";
import { recordFromStatementSchema } from "@/server/schemas";

export const POST = withAuth({ capability: "payments:write" }, async ({ req, actor }) => {
  const body = await readJson(req, recordFromStatementSchema);
  return { data: await recordPaymentFromStatement(actor, body.statementTransactionId) };
});
