import { unreconcile } from "@/server/reconciliation";
import { readJson, withAuth } from "@/server/http";
import { unreconcileSchema } from "@/server/schemas";

export const POST = withAuth({ capability: "reconciliation:write" }, async ({ req, actor }) => {
  const body = await readJson(req, unreconcileSchema);
  await unreconcile(actor, body.attemptId, body.reason);
  return { data: { ok: true } };
});
