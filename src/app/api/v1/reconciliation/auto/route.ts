import { autoReconcile } from "@/server/reconciliation";
import { withAuth } from "@/server/http";

export const POST = withAuth({ capability: "reconciliation:write" }, async ({ actor }) => {
  return { data: await autoReconcile(actor) };
});
