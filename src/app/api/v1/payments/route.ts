import { NextResponse } from "next/server";
import { listPayments, recordPayment } from "@/server/payments";
import { pageMeta, readJson, readPage, withAuth } from "@/server/http";
import { paymentCreateSchema } from "@/server/schemas";
import { toPositiveMinor } from "@/server/parse";

export const GET = withAuth({ capability: "payments:read" }, async ({ req, actor }) => {
  const search = new URL(req.url).searchParams;
  const page = readPage(search);
  const result = await listPayments(actor, {
    q: search.get("q") ?? undefined,
    status: search.get("status") ?? undefined,
    method: search.get("method") ?? undefined,
    source: search.get("source") ?? undefined,
    customerId: search.get("customerId") ?? undefined,
    from: search.get("from") ?? undefined,
    to: search.get("to") ?? undefined,
    sort: search.get("sort") ?? undefined,
    page: page.page,
    pageSize: page.pageSize,
  });
  return { data: result.rows, meta: pageMeta(page, result.total) };
});

export const POST = withAuth({ capability: "payments:write" }, async ({ req, actor }) => {
  const body = await readJson(req, paymentCreateSchema);
  const amount = toPositiveMinor(body.amount, actor.baseCurrency, "Payment amount");
  const result = await recordPayment(actor, {
    customerId: body.customerId ?? null,
    amountMinor: amount,
    method: body.method,
    receivedAt: body.receivedAt ?? undefined,
    reference: body.reference ?? null,
    notes: body.notes ?? null,
  }, {
    idempotencyKey: body.idempotencyKey ?? null,
  });
  return NextResponse.json({ data: result }, { status: result.duplicate ? 200 : 201 });
});
