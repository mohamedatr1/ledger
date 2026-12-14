import { getInvoice } from "@/server/invoices";
import { withAuth } from "@/server/http";

export const GET = withAuth({ capability: "invoices:read" }, async ({ actor, params }) => {
  return { data: await getInvoice(actor, params.id) };
});
