import { NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getDb, nowIso, transaction } from "@/db";
import { AppError, notFound, validation } from "@/lib/errors";
import { newId, sha256Hex } from "@/lib/ids";
import { recordAudit } from "@/server/audit";
import { getOrganization } from "@/server/orgs";
import { clientIp, rateLimit, withPublic } from "@/server/http";
import { refundPayment, recordPayment } from "@/server/payments";
import { webhookSchema } from "@/server/schemas";
import { toPositiveMinor } from "@/server/parse";

export const POST = withPublic(async ({ req, params }) => {
  rateLimit(`webhook:${clientIp(req)}`, 600, 60_000);

  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > 1_000_000) throw new AppError("validation_error", 413, "Webhook payload is too large");
  const raw = await req.text();
  if (raw.length > 1_000_000) throw new AppError("validation_error", 413, "Webhook payload is too large");

  const timestamp = req.headers.get("x-ledger-timestamp");
  const signature = req.headers.get("x-ledger-signature");
  if (!timestamp || !signature) throw new AppError("unauthorized", 401, "Missing webhook signature");
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) {
    throw new AppError("unauthorized", 401, "Webhook timestamp is outside the allowed window");
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw validation("Webhook payload must be valid JSON");
  }
  const event = webhookSchema.parse(body);

  const db = getDb();
  const org = await db
    .prepare("SELECT id, name, slug, base_currency, webhook_secret FROM organizations WHERE lower(slug) = lower(?) AND archived_at IS NULL")
    .get(params.orgSlug) as
    | { id: string; name: string; slug: string; base_currency: string; webhook_secret: string }
    | undefined;
  if (!org) throw notFound("Organization");
  if (!org.webhook_secret) throw new AppError("internal_error", 503, "Webhook secret is not configured");

  const expected = createHmac("sha256", org.webhook_secret).update(`${timestamp}.${org.slug}.${raw}`).digest("hex");
  const provided = signature.replace(/^v1=/, "").trim();
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(provided, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new AppError("unauthorized", 401, "Invalid webhook signature");
  }
  const currency = event.data.currency.toUpperCase();
  if (currency !== org.base_currency) {
    throw validation(
      `This organization keeps its books in ${org.base_currency}; ${currency} payment events cannot be posted`,
    );
  }
  const provider = event.provider.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40);

  const owner = await db
    .prepare(
      `SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.org_id = ? AND m.role = 'owner' ORDER BY m.created_at LIMIT 1`,
    )
    .get(org.id) as { id: string; name: string } | undefined;
  if (!owner) throw new AppError("internal_error", 500, "Organization has no owner to attribute the event to");
  const actor = { userId: owner.id, userName: owner.name, orgId: org.id, role: "owner" as const };

  const duplicate = await db
    .prepare("SELECT id FROM webhook_events WHERE org_id = ? AND external_event_id = ?")
    .get(org.id, event.eventId) as { id: string } | undefined;
  if (duplicate) {
    return NextResponse.json({
      data: { duplicate: true, eventId: event.eventId, message: "Event already processed" },
    });
  }

  const amount = toPositiveMinor(event.data.amount, org.base_currency, "Webhook amount");

  const result = await transaction(async (tx) => {
    const webhookId = newId("whk");
    await tx.prepare(
      `INSERT INTO webhook_events
        (id, org_id, provider, external_event_id, received_at, payload_hash, status)
       VALUES (?, ?, ?, ?, ?, ?, 'processed')`,
    ).run(webhookId, org.id, provider, event.eventId, nowIso(), sha256Hex(raw));

    let paymentId: string | null = null;
    if (event.type === "payment.succeeded") {
      let customerId: string | null = null;
      if (event.data.customerEmail) {
        const customer = await tx
          .prepare("SELECT id FROM customers WHERE org_id = ? AND lower(email) = lower(?)")
          .get(org.id, event.data.customerEmail) as { id: string } | undefined;
        customerId = customer?.id ?? null;
      }
      const recorded = await recordPayment(
        actor,
        {
          customerId,
          amountMinor: amount,
          method: event.data.method ?? "bank_transfer",
          receivedAt: event.data.receivedAt,
          reference: event.data.reference,
          notes: `Provider event ${event.eventId}`,
        },
        {
          source: "provider",
          provider,
          externalId: event.data.transactionId,
          idempotencyKey: `webhook:${event.eventId}`,
          duplicateBehavior: "return",
        },
      );
      paymentId = recorded.paymentId;
      await tx.prepare("UPDATE webhook_events SET status = 'processed' WHERE id = ?").run(webhookId);
    } else {
      const externalPaymentId = event.data.paymentExternalId ?? event.data.transactionId;
      const payment = await tx
        .prepare("SELECT id FROM payments WHERE org_id = ? AND provider = ? AND external_id = ?")
        .get(org.id, provider, externalPaymentId) as { id: string } | undefined;
      if (!payment) throw notFound("Payment referenced by refund event");
      await refundPayment(actor, payment.id, amount, `Provider refund event ${event.eventId}`);
      paymentId = payment.id;
    }

    recordAudit(tx, org.id, { userId: owner.id, label: `${owner.name} (webhook)` }, {
      action: "webhook.processed",
      entityType: "webhook_event",
      entityId: webhookId,
      summary: `${event.type} processed for ${provider} event ${event.eventId}`,
      metadata: { provider, eventId: event.eventId, paymentId, amount },
    });
    return { webhookId, paymentId };
  });

  return NextResponse.json({ data: { duplicate: false, ...result } });
});
