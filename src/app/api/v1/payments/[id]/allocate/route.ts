import { allocatePayment } from "@/server/payments";
import { readJson, withAuth } from "@/server/http";
import { allocationSchema } from "@/server/schemas";
import { toPositiveMinor } from "@/server/parse";

export const POST = withAuth({ capability: "payments:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, allocationSchema);
  const amount = toPositiveMinor(body.amount, actor.baseCurrency, "Allocation amount");
  return {
    data: await allocatePayment(actor, {
      paymentId: params.id,
      invoiceId: body.invoiceId,
      amountMinor: amount,
    }),
  };
});
