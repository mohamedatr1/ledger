import { issueInvoice } from "@/server/invoices";
import { withAuth } from "@/server/http";

export const POST = withAuth({ capability: "invoices:write" }, async ({ actor, params }) => {
  return { data: await issueInvoice(actor, params.id) };
});
