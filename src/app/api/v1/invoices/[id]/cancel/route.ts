import { cancelInvoice } from "@/server/invoices";
import { readJson, withAuth } from "@/server/http";
import { invoiceCancelSchema } from "@/server/schemas";

export const POST = withAuth({ capability: "invoices:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, invoiceCancelSchema);
  await cancelInvoice(actor, params.id, body.reason);
  return { data: { ok: true } };
});
