import { refundPayment } from "@/server/payments";
import { readJson, withAuth } from "@/server/http";
import { refundSchema } from "@/server/schemas";
import { toPositiveMinor } from "@/server/parse";

export const POST = withAuth({ capability: "payments:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, refundSchema);
  const amount = toPositiveMinor(body.amount, actor.baseCurrency, "Refund amount");
  return { data: await refundPayment(actor, params.id, amount, body.reason) };
});
