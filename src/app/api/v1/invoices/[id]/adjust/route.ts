import { adjustInvoice } from "@/server/invoices";
import { readJson, withAuth } from "@/server/http";
import { invoiceAdjustSchema } from "@/server/schemas";
import { toPositiveMinor } from "@/server/parse";

export const POST = withAuth({ capability: "invoices:write" }, async ({ req, actor, params }) => {
  const body = await readJson(req, invoiceAdjustSchema);
  const amount = toPositiveMinor(body.amount, actor.baseCurrency, "Adjustment amount");
  return { data: await adjustInvoice(actor, params.id, amount, body.reason) };
});
