import { reverseAllocation } from "@/server/payments";
import { readJson, withAuth } from "@/server/http";
import { reasonSchema } from "@/server/schemas";

export const POST = withAuth({ capability: "payments:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, reasonSchema);
  await reverseAllocation(actor, params.id, body.reason);
  return { data: { ok: true } };
});
