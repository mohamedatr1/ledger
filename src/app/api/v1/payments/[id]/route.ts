import { getPayment } from "@/server/payments";
import { withAuth } from "@/server/http";

export const GET = withAuth({ capability: "payments:read" }, async ({ actor, params }) => {
  return { data: await getPayment(actor, params.id) };
});
