import { confirmReconciliation } from "@/server/reconciliation";
import { readJson, withAuth } from "@/server/http";
import { reconcileSchema } from "@/server/schemas";
import { toPositiveMinor } from "@/server/parse";

export const POST = withAuth({ capability: "reconciliation:write" }, async ({ req, actor }) => {
  const body = await readJson(req, reconcileSchema);
  const matches = body.matches.map((m) => ({
    paymentId: m.paymentId,
    amountMinor: toPositiveMinor(m.amount, actor.baseCurrency, "Match amount"),
  }));
  const result = await confirmReconciliation(actor, {
    statementTransactionId: body.statementTransactionId,
    matches,
    notes: body.notes,
    acknowledgeDuplicate: body.acknowledgeDuplicate,
    origin: body.origin,
  });
  return { data: result };
});
