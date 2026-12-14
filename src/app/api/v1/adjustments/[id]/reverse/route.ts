import { reverseInvoiceAdjustment } from "@/server/invoices";
import { readJson, withAuth } from "@/server/http";
import { reasonSchema } from "@/server/schemas";

export const POST = withAuth({ capability: "invoices:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, reasonSchema);
  return { data: await reverseInvoiceAdjustment(actor, params.id, body.reason) };
});
