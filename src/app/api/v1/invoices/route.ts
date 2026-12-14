import { createInvoice, listInvoices } from "@/server/invoices";
import { pageMeta, readJson, readPage, withAuth } from "@/server/http";
import { invoiceCreateSchema } from "@/server/schemas";
import { toMinor } from "@/server/parse";

export const GET = withAuth({ capability: "invoices:read" }, async ({ req, actor }) => {
  const search = new URL(req.url).searchParams;
  const page = readPage(search);
  const result = await listInvoices(actor, {
    q: search.get("q") ?? undefined,
    status: search.get("status") ?? undefined,
    customerId: search.get("customerId") ?? undefined,
    from: search.get("from") ?? undefined,
    to: search.get("to") ?? undefined,
    sort: search.get("sort") ?? undefined,
    page: page.page,
    pageSize: page.pageSize,
  });
  return { data: result.rows, meta: pageMeta(page, result.total) };
});

export const POST = withAuth({ capability: "invoices:write", status: 201 }, async ({ req, actor }) => {
  const body = await readJson(req, invoiceCreateSchema);
  const lines = body.lines.map((line) => ({
    description: line.description,
    quantity: line.quantity,
    unitPriceMinor: toMinor(line.unitPrice, actor.baseCurrency, "Unit price"),
  }));
  const invoice = await createInvoice(actor, {
    customerId: body.customerId,
    number: body.number,
    issueDate: body.issueDate,
    dueDate: body.dueDate,
    taxRateBps: body.taxRateBps ?? 0,
    notes: body.notes,
    status: body.status ?? "issued",
    lines,
  });
  return { data: invoice };
});
