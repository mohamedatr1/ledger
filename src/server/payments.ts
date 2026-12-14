import { getDb, nowIso, todayIso, transaction, type Db } from "@/db";
import { AppError, notFound, validation } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { assertMinor } from "@/lib/money";
import { requireCapability, type ServiceActor } from "@/lib/actor";
import { recordAudit } from "@/server/audit";
import { ACCOUNT } from "@/server/orgs";
import { postJournal, reverseJournal } from "@/server/ledger";
import { emitEvent } from "@/server/outbox";
import { escapeLike } from "@/server/customers";

export type PaymentMethod = "bank_transfer" | "card" | "cash" | "check" | "direct_debit" | "other";
export type PaymentSource = "manual" | "import" | "provider" | "bank_statement";

export interface PaymentRow {
  id: string;
  org_id: string;
  customer_id: string | null;
  source: PaymentSource;
  method: PaymentMethod;
  amount_minor: number;
  currency: string;
  received_at: string;
  reference: string | null;
  external_id: string | null;
  provider: string;
  status: string;
  notes: string | null;
  import_id: string | null;
  idempotency_key: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

function normalizeTimestamp(value?: string | null): string {
  if (!value) return nowIso();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00.000Z`;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw validation("Received date is invalid");
  const iso = new Date(parsed).toISOString();
  if (parsed > Date.now() + 86_400_000) throw validation("Received date cannot be in the future");
  return iso;
}

export async function recomputePaymentStatus(db: Db, paymentId: string) {
  const row = await db.prepare("SELECT status, amount_minor, allocated_minor, refunded_minor FROM v_payment_balances WHERE id = ?").get(paymentId) as
    | { status: string; amount_minor: number; allocated_minor: number; refunded_minor: number }
    | undefined;
  if (!row) throw notFound("Payment");
  if (row.status === "reversed") return "reversed";
  let status: string;
  if (row.refunded_minor >= row.amount_minor) status = "refunded";
  else if (row.refunded_minor > 0) status = "partially_refunded";
  else if (row.allocated_minor >= row.amount_minor) status = "allocated";
  else if (row.allocated_minor > 0) status = "partially_allocated";
  else status = "unallocated";
  if (status !== row.status) {
    await db.prepare("UPDATE payments SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso(), paymentId);
  }
  return status;
}

export interface RecordPaymentOptions {
  source?: PaymentSource;
  provider?: string;
  externalId?: string | null;
  idempotencyKey?: string | null;
  importId?: string | null;
  /** Provider/import duplicates return the existing payment instead of failing. */
  duplicateBehavior?: "return" | "error";
  skipCapabilityCheck?: boolean;
}

export interface RecordedPayment {
  paymentId: string;
  duplicate: boolean;
  status: string;
}

export async function recordPayment(
  actor: ServiceActor,
  input: {
    customerId?: string | null;
    amountMinor: number;
    method: PaymentMethod;
    receivedAt?: string;
    reference?: string | null;
    notes?: string | null;
    currency?: string;
  },
  options: RecordPaymentOptions = {},
) {
  if (!options.skipCapabilityCheck) requireCapability(actor, "payments:write");
  assertMinor(input.amountMinor);
  if (input.amountMinor <= 0) throw validation("Payment amount must be greater than zero");
  const method = input.method;
  if (!["bank_transfer", "card", "cash", "check", "direct_debit", "other"].includes(method)) {
    throw validation("Unsupported payment method");
  }
  const source = options.source ?? "manual";
  const provider = options.provider ?? (source === "import" ? "bank_import" : "ledger");
  const duplicateBehavior = options.duplicateBehavior ?? "error";
  const receivedAt = normalizeTimestamp(input.receivedAt);

  return await transaction(async (db) => {
    const organization = await db.prepare("SELECT base_currency, name FROM organizations WHERE id = ?").get(actor.orgId) as { base_currency: string; name: string } | undefined;
    if (!organization) throw notFound("Organization");
    const currency = (input.currency ?? organization.base_currency).toUpperCase();
    if (currency !== organization.base_currency) {
      throw validation(
        `This organization keeps its books in ${organization.base_currency}. Payments in ${currency} are not supported.`,
      );
    }

    if (options.idempotencyKey) {
      const existing = await db.prepare("SELECT id, status FROM payments WHERE org_id = ? AND idempotency_key = ?").get(actor.orgId, options.idempotencyKey) as { id: string; status: string } | undefined;
      if (existing) return { paymentId: existing.id, duplicate: true, status: existing.status };
    }
    if (options.externalId) {
      const existing = await db.prepare("SELECT id, status FROM payments WHERE org_id = ? AND provider = ? AND external_id = ?").get(actor.orgId, provider, options.externalId) as { id: string; status: string } | undefined;
      if (existing) {
        if (duplicateBehavior === "return") {
          return { paymentId: existing.id, duplicate: true, status: existing.status };
        }
        throw new AppError("duplicate", 409, "A payment with that external transaction id already exists");
      }
    }

    let customer: { id: string; name: string; status: string } | null = null;
    if (input.customerId) {
      customer =
        (await db.prepare("SELECT id, name, status FROM customers WHERE id = ? AND org_id = ?").get(input.customerId, actor.orgId) as { id: string; name: string; status: string } | null) ??
        null;
      if (!customer) throw notFound("Customer");
      if (customer.status === "archived") throw validation("Cannot record a payment for an archived customer");
    }

    const id = newId("pay");
    const now = nowIso();
    await db.prepare(`INSERT INTO payments
      (id, org_id, customer_id, source, method, amount_minor, currency, received_at, reference,
       external_id, provider, status, notes, import_id, idempotency_key, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unallocated', ?, ?, ?, ?, ?, ?)`).run(id,
    actor.orgId,
    customer?.id ?? null,
    source,
    method,
    input.amountMinor,
    currency,
    receivedAt,
    input.reference?.trim() || null,
    options.externalId ?? null,
    provider,
    input.notes?.trim() || null,
    options.importId ?? null,
    options.idempotencyKey ?? null,
    actor.userId,
    now,
    now,);

    await postJournal(
      db,
      actor,
      {
        entryDate: receivedAt.slice(0, 10),
        memo: `Payment received${customer ? ` from ${customer.name}` : ""}${input.reference ? ` (${input.reference})` : ""}`,
        sourceType: "payment",
        sourceId: id,
        lines: [
          { accountCode: ACCOUNT.cash, debit: input.amountMinor },
          { accountCode: ACCOUNT.customerCredits, credit: input.amountMinor },
        ],
      },
      { skipAudit: true },
    );

    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "payment.recorded",
      entityType: "payment",
      entityId: id,
      summary: `Payment of ${input.amountMinor} minor units ${currency} recorded`,
      metadata: {
        method,
        source,
        externalId: options.externalId ?? null,
        reference: input.reference ?? null,
      },
    });
    await emitEvent(db, actor.orgId, {
      type: "payment.received",
      aggregateType: "payment",
      aggregateId: id,
      dedupeKey: `payment.received:${id}`,
      payload: { paymentId: id, amount: input.amountMinor, currency, method, source },
    });

    return { paymentId: id, duplicate: false, status: "unallocated" };
  });
}

export async function allocatePayment(
  actor: ServiceActor,
  input: { paymentId: string; invoiceId: string; amountMinor: number },
) {
  requireCapability(actor, "payments:write");
  assertMinor(input.amountMinor);
  if (input.amountMinor <= 0) throw validation("Allocation amount must be greater than zero");

  return await transaction(async (db) => {
    const payment = await db.prepare("SELECT * FROM payments WHERE id = ? AND org_id = ?").get(input.paymentId, actor.orgId) as PaymentRow | undefined;
    if (!payment) throw notFound("Payment");
    if (payment.status === "reversed") {
      throw new AppError("invalid_transition", 409, "A reversed payment cannot be allocated");
    }
    const invoice = await db.prepare(`SELECT b.*, c.name AS customer_name FROM v_invoice_balances b
     JOIN customers c ON c.id = b.customer_id WHERE b.id = ? AND b.org_id = ?`).get(input.invoiceId, actor.orgId) as
      | {
          id: string;
          number: string;
          status: string;
          customer_id: string;
          customer_name: string;
          outstanding_minor: number;
          currency: string;
        }
      | undefined;
    if (!invoice) throw notFound("Invoice");
    if (invoice.status !== "issued") {
      throw new AppError("invalid_transition", 409, "Only issued invoices can accept payments");
    }
    if (payment.customer_id && payment.customer_id !== invoice.customer_id) {
      throw validation("This payment belongs to a different customer than the invoice");
    }
    if (invoice.currency !== payment.currency) throw validation("Currency mismatch");
    if (input.amountMinor > invoice.outstanding_minor) {
      throw new AppError(
        "conflict",
        409,
        `Allocation exceeds the invoice outstanding balance of ${invoice.outstanding_minor} minor units`,
      );
    }
    const paymentBalance = await db.prepare("SELECT unallocated_minor, allocated_minor FROM v_payment_balances WHERE id = ?").get(payment.id) as { unallocated_minor: number; allocated_minor: number };
    if (input.amountMinor > paymentBalance.unallocated_minor) {
      throw new AppError("conflict", 409, "Allocation exceeds the payment's unapplied balance");
    }
    if (!payment.customer_id) {
      await db.prepare("UPDATE payments SET customer_id = ?, updated_at = ? WHERE id = ?").run(invoice.customer_id,
      nowIso(),
      payment.id,);
    }

    const id = newId("all");
    await db.prepare(`INSERT INTO allocations (id, org_id, payment_id, invoice_id, amount_minor, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, actor.orgId, payment.id, invoice.id, input.amountMinor, actor.userId, nowIso());

    await postJournal(
      db,
      actor,
      {
        entryDate: todayIso(),
        memo: `Applied payment ${payment.reference ?? payment.id.slice(-6)} to invoice ${invoice.number}`,
        sourceType: "allocation",
        sourceId: id,
        lines: [
          { accountCode: ACCOUNT.customerCredits, debit: input.amountMinor },
          { accountCode: ACCOUNT.receivable, credit: input.amountMinor },
        ],
      },
      { skipAudit: true },
    );

    const status = await recomputePaymentStatus(db, payment.id);
    const after = await db.prepare("SELECT outstanding_minor, paid_minor FROM v_invoice_balances WHERE id = ?").get(invoice.id) as { outstanding_minor: number; paid_minor: number };
    const remaining = await db.prepare("SELECT unallocated_minor FROM v_payment_balances WHERE id = ?").get(payment.id) as { unallocated_minor: number };

    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "payment.allocated",
      entityType: "allocation",
      entityId: id,
      summary: `Applied ${input.amountMinor} minor units to invoice ${invoice.number}`,
      metadata: {
        paymentId: payment.id,
        invoiceId: invoice.id,
        amount: input.amountMinor,
        paymentStatus: status,
      },
    });
    await emitEvent(db, actor.orgId, {
      type: "payment.allocated",
      aggregateType: "payment",
      aggregateId: payment.id,
      dedupeKey: `payment.allocated:${id}`,
      payload: { allocationId: id, paymentId: payment.id, invoiceId: invoice.id, amount: input.amountMinor },
    });
    if (after.outstanding_minor <= 0) {
      await emitEvent(db, actor.orgId, {
        type: "invoice.paid",
        aggregateType: "invoice",
        aggregateId: invoice.id,
        dedupeKey: `invoice.paid:${invoice.id}`,
        payload: { invoiceId: invoice.id, totalPaid: after.paid_minor },
      });
    }
    return {
      allocationId: id,
      invoiceOutstanding: after.outstanding_minor,
      paymentUnallocated: remaining.unallocated_minor,
    };
  });
}

export async function reverseAllocation(actor: ServiceActor, allocationId: string, reason: string) {
  requireCapability(actor, "payments:write");
  const clean = reason.trim();
  if (clean.length < 3) throw validation("Provide a reason for reversing the allocation");
  await transaction(async (db) => {
    const allocation = await db.prepare("SELECT * FROM allocations WHERE id = ? AND org_id = ?").get(allocationId, actor.orgId) as
      | { id: string; payment_id: string; invoice_id: string; amount_minor: number; reversed_at: string | null }
      | undefined;
    if (!allocation) throw notFound("Allocation");
    if (allocation.reversed_at) throw new AppError("invalid_transition", 409, "Allocation is already reversed");
    const original = await db.prepare("SELECT id FROM journal_entries WHERE org_id = ? AND source_type = 'allocation' AND source_id = ?").get(actor.orgId, allocationId) as { id: string } | undefined;
    if (!original) throw new AppError("conflict", 409, "Allocation journal is missing; cannot reverse safely");
    await reverseJournal(db, actor, original.id, {
      memo: `Allocation reversed: ${clean}`,
      sourceType: "allocation_reversal",
      sourceId: allocationId,
    });
    await db.prepare("UPDATE allocations SET reversed_at = ?, reversed_by = ?, reversal_reason = ? WHERE id = ?").run(nowIso(), actor.userId, clean, allocationId);
    await recomputePaymentStatus(db, allocation.payment_id);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "allocation.reversed",
      entityType: "allocation",
      entityId: allocationId,
      summary: `Allocation reversed: ${clean}`,
      metadata: { paymentId: allocation.payment_id, invoiceId: allocation.invoice_id, amount: allocation.amount_minor },
    });
    await emitEvent(db, actor.orgId, {
      type: "allocation.reversed",
      aggregateType: "allocation",
      aggregateId: allocationId,
      dedupeKey: `allocation.reversed:${allocationId}`,
      payload: { allocationId, amount: allocation.amount_minor },
    });
  });
}

export async function refundPayment(
  actor: ServiceActor,
  paymentId: string,
  amountMinor: number,
  reason: string,
) {
  requireCapability(actor, "payments:write");
  assertMinor(amountMinor);
  if (amountMinor <= 0) throw validation("Refund amount must be greater than zero");
  const clean = reason.trim();
  if (clean.length < 3) throw validation("Provide a refund reason");
  return await transaction(async (db) => {
    const payment = await db.prepare(`SELECT p.*, pb.unallocated_minor FROM payments p JOIN v_payment_balances pb ON pb.id = p.id
     WHERE p.id = ? AND p.org_id = ?`).get(paymentId, actor.orgId) as (PaymentRow & { unallocated_minor: number }) | undefined;
    if (!payment) throw notFound("Payment");
    if (payment.status === "reversed") throw new AppError("invalid_transition", 409, "Payment is reversed");
    const reconciled = await db.prepare(`SELECT COUNT(*) AS c FROM reconciliation_matches rm
     JOIN reconciliation_attempts ra ON ra.id = rm.attempt_id
     WHERE rm.payment_id = ? AND ra.status = 'confirmed'`).get(paymentId) as { c: number };
    if (reconciled.c > 0) {
      throw new AppError("conflict", 409, "Unreconcile this payment before refunding it");
    }
    if (amountMinor > payment.unallocated_minor) {
      throw new AppError(
        "conflict",
        409,
        "Refunds can only be made from unapplied funds. Unallocate the payment first.",
      );
    }
    const journal = await postJournal(
      db,
      actor,
      {
        entryDate: todayIso(),
        memo: `Refund on payment ${payment.reference ?? payment.id.slice(-6)}`,
        sourceType: "refund",
        sourceId: paymentId,
        lines: [
          { accountCode: ACCOUNT.customerCredits, debit: amountMinor },
          { accountCode: ACCOUNT.cash, credit: amountMinor },
        ],
      },
      { skipAudit: true },
    );
    const id = newId("ref");
    await db.prepare(`INSERT INTO refunds (id, org_id, payment_id, amount_minor, reason, journal_id, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, actor.orgId, paymentId, amountMinor, clean, journal.id, actor.userId, nowIso());
    const status = await recomputePaymentStatus(db, paymentId);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "payment.refunded",
      entityType: "refund",
      entityId: id,
      summary: `Refund of ${amountMinor} minor units: ${clean}`,
      metadata: { paymentId, amount: amountMinor, status },
    });
    await emitEvent(db, actor.orgId, {
      type: "payment.refunded",
      aggregateType: "payment",
      aggregateId: paymentId,
      dedupeKey: `payment.refunded:${id}`,
      payload: { refundId: id, paymentId, amount: amountMinor },
    });
    return { refundId: id };
  });
}

export async function reversePayment(actor: ServiceActor, paymentId: string, reason: string) {
  requireCapability(actor, "payments:write");
  const clean = reason.trim();
  if (clean.length < 3) throw validation("Provide a reversal reason");
  await transaction(async (db) => {
    const payment = await db.prepare("SELECT * FROM payments WHERE id = ? AND org_id = ?").get(paymentId, actor.orgId) as PaymentRow | undefined;
    if (!payment) throw notFound("Payment");
    if (payment.status === "reversed") throw new AppError("invalid_transition", 409, "Payment is already reversed");
    const refunds = await db.prepare("SELECT COUNT(*) AS c FROM refunds WHERE payment_id = ?").get(paymentId) as { c: number };
    if (refunds.c > 0) {
      throw new AppError("conflict", 409, "Payments with refunds cannot be reversed");
    }
    const reconciled = await db.prepare(`SELECT COUNT(*) AS c FROM reconciliation_matches rm
     JOIN reconciliation_attempts ra ON ra.id = rm.attempt_id
     WHERE rm.payment_id = ? AND ra.status = 'confirmed'`).get(paymentId) as { c: number };
    if (reconciled.c > 0) {
      throw new AppError("conflict", 409, "Unreconcile this payment before reversing it");
    }
    const allocations = await db.prepare("SELECT * FROM allocations WHERE payment_id = ? AND reversed_at IS NULL").all(paymentId) as Array<{ id: string; amount_minor: number; invoice_id: string }>;
    for (const allocation of allocations) {
      const original = await db.prepare("SELECT id FROM journal_entries WHERE org_id = ? AND source_type = 'allocation' AND source_id = ?").get(actor.orgId, allocation.id) as { id: string } | undefined;
      if (original) {
        await reverseJournal(db, actor, original.id, {
          memo: `Payment reversed â€” allocation ${allocation.id.slice(-6)}`,
          sourceType: "allocation_reversal",
          sourceId: allocation.id,
        });
      }
      await db.prepare("UPDATE allocations SET reversed_at = ?, reversed_by = ?, reversal_reason = ? WHERE id = ?").run(nowIso(), actor.userId, `Payment reversed: ${clean}`, allocation.id);
    }
    const receipt = await db.prepare("SELECT id FROM journal_entries WHERE org_id = ? AND source_type = 'payment' AND source_id = ?").get(actor.orgId, paymentId) as { id: string } | undefined;
    if (!receipt) throw new AppError("conflict", 409, "Payment journal is missing; cannot reverse safely");
    await reverseJournal(db, actor, receipt.id, {
      memo: `Payment reversed: ${clean}`,
      sourceType: "payment_reversal",
      sourceId: paymentId,
    });
    await db.prepare("UPDATE payments SET status = 'reversed', notes = COALESCE(notes, '') || ?, updated_at = ? WHERE id = ?").run(`\nReversed: ${clean}`,
    nowIso(),
    paymentId,);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "payment.reversed",
      entityType: "payment",
      entityId: paymentId,
      summary: `Payment reversed: ${clean}`,
      metadata: { amount: payment.amount_minor, reason: clean, allocationsReversed: allocations.length },
    });
    await emitEvent(db, actor.orgId, {
      type: "payment.reversed",
      aggregateType: "payment",
      aggregateId: paymentId,
      dedupeKey: `payment.reversed:${paymentId}`,
      payload: { paymentId, amount: payment.amount_minor, reason: clean },
    });
  });
}

export interface PaymentListRow extends PaymentRow {
  customer_name: string | null;
  allocated_minor: number;
  refunded_minor: number;
  unallocated_minor: number;
  reconciled_minor: number;
  created_by_name: string;
}

export async function listPayments(
  actor: ServiceActor,
  query: {
    q?: string;
    status?: string;
    method?: string;
    source?: string;
    customerId?: string;
    from?: string;
    to?: string;
    sort?: string;
    page: number;
    pageSize: number;
  },
) {
  const db = getDb();
  const conditions = ["pb.org_id = ?"];
  const params: unknown[] = [actor.orgId];
  if (query.q) {
    conditions.push("(p.reference LIKE ? ESCAPE '\\' OR p.external_id LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLike(query.q)}%`;
    params.push(pattern, pattern, pattern);
  }
  if (query.status) {
    conditions.push("pb.status = ?");
    params.push(query.status);
  }
  if (query.method) {
    conditions.push("p.method = ?");
    params.push(query.method);
  }
  if (query.source) {
    conditions.push("p.source = ?");
    params.push(query.source);
  }
  if (query.customerId) {
    conditions.push("p.customer_id = ?");
    params.push(query.customerId);
  }
  if (query.from) {
    conditions.push("substr(p.received_at, 1, 10) >= ?");
    params.push(query.from);
  }
  if (query.to) {
    conditions.push("substr(p.received_at, 1, 10) <= ?");
    params.push(query.to);
  }
  const where = conditions.join(" AND ");
  const total = (
    await db.prepare(`SELECT COUNT(*) AS c FROM v_payment_balances pb JOIN payments p ON p.id = pb.id
     LEFT JOIN customers c ON c.id = p.customer_id WHERE ${where}`).get(...params) as { c: number }
  ).c;
  const sortMap: Record<string, string> = {
    newest: "p.received_at DESC, p.created_at DESC",
    oldest: "p.received_at ASC",
    amount: "p.amount_minor DESC",
    unallocated: "pb.unallocated_minor DESC",
  };
  const order = sortMap[query.sort ?? "newest"] ?? sortMap.newest;
  const rows = await db.prepare(`SELECT p.*, c.name AS customer_name, pb.allocated_minor, pb.refunded_minor, pb.unallocated_minor,
          u.name AS created_by_name,
          COALESCE((SELECT SUM(rm.amount_minor) FROM reconciliation_matches rm
            JOIN reconciliation_attempts ra ON ra.id = rm.attempt_id
            WHERE rm.payment_id = p.id AND ra.status = 'confirmed'), 0) AS reconciled_minor
   FROM v_payment_balances pb
   JOIN payments p ON p.id = pb.id
   JOIN users u ON u.id = p.created_by
   LEFT JOIN customers c ON c.id = p.customer_id
   WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, query.pageSize, (query.page - 1) * query.pageSize) as PaymentListRow[];
  return { rows, total };
}

export async function getPayment(actor: ServiceActor, paymentId: string) {
  const db = getDb();
  const payment = await db.prepare(`SELECT p.*, c.name AS customer_name, pb.allocated_minor, pb.refunded_minor, pb.unallocated_minor,
          u.name AS created_by_name
   FROM v_payment_balances pb JOIN payments p ON p.id = pb.id
   JOIN users u ON u.id = p.created_by LEFT JOIN customers c ON c.id = p.customer_id
   WHERE p.id = ? AND p.org_id = ?`).get(paymentId, actor.orgId) as
    | (PaymentRow & {
        customer_name: string | null;
        allocated_minor: number;
        refunded_minor: number;
        unallocated_minor: number;
        created_by_name: string;
      })
    | undefined;
  if (!payment) throw notFound("Payment");
  const allocations = await db.prepare(`SELECT al.*, i.number AS invoice_number, i.due_date, i.total_minor AS invoice_total_minor
   FROM allocations al JOIN invoices i ON i.id = al.invoice_id
   WHERE al.payment_id = ? ORDER BY al.created_at`).all(paymentId);
  const refunds = await db.prepare("SELECT r.*, u.name AS created_by_name FROM refunds r JOIN users u ON u.id = r.created_by WHERE r.payment_id = ?").all(paymentId);
  const reconciliations = await db.prepare(`SELECT ra.*, st.txn_date, st.description, st.amount_minor AS statement_amount_minor, st.id AS statement_transaction_id
   FROM reconciliation_matches rm JOIN reconciliation_attempts ra ON ra.id = rm.attempt_id
   JOIN statement_transactions st ON st.id = ra.statement_transaction_id
   WHERE rm.payment_id = ? ORDER BY ra.created_at`).all(paymentId);
  const journals = await db.prepare(`SELECT j.id, j.number, j.entry_date, j.memo, j.status, j.reversal_of, j.reversed_by_journal_id
   FROM journal_entries j WHERE j.org_id = ? AND (
     (j.source_type = 'payment' AND j.source_id = ?) OR
     (j.source_type = 'payment_reversal' AND j.source_id = ?) OR
     (j.source_type = 'refund' AND j.source_id = ?) OR
     (j.source_type = 'allocation' AND j.source_id IN (SELECT id FROM allocations WHERE payment_id = ?))
   ) ORDER BY j.number`).all(actor.orgId, paymentId, paymentId, paymentId, paymentId);
  return { payment, allocations, refunds, reconciliations, journals };
}

export async function openInvoicesForCustomer(actor: ServiceActor, customerId: string) {
  const db = getDb();
  return await db.prepare(`SELECT b.id, b.number, b.due_date, b.total_minor, b.outstanding_minor, b.currency
   FROM v_invoice_balances b
   WHERE b.org_id = ? AND b.customer_id = ? AND b.status = 'issued' AND b.outstanding_minor > 0
   ORDER BY b.due_date ASC`).all(actor.orgId, customerId) as Array<{
    id: string;
    number: string;
    due_date: string;
    total_minor: number;
    outstanding_minor: number;
    currency: string;
  }>;
}

export async function unappliedPaymentsForCustomer(actor: ServiceActor, customerId: string) {
  const db = getDb();
  return await db.prepare(`SELECT pb.id, pb.amount_minor, pb.unallocated_minor, pb.received_at, pb.currency,
          p.reference, p.method, p.source
   FROM v_payment_balances pb JOIN payments p ON p.id = pb.id
   WHERE pb.org_id = ? AND pb.customer_id = ? AND pb.status <> 'reversed'
     AND pb.unallocated_minor > 0
   ORDER BY pb.received_at DESC`).all(actor.orgId, customerId) as Array<{
    id: string;
    amount_minor: number;
    unallocated_minor: number;
    received_at: string;
    currency: string;
    reference: string | null;
    method: string;
    source: string;
  }>;
}

export async function paymentMethodDistribution(actor: ServiceActor, from: string, to: string) {
  const db = getDb();
  return await db.prepare(`SELECT p.method, COUNT(*) AS count, SUM(p.amount_minor) AS amount_minor
   FROM payments p
   WHERE p.org_id = ? AND p.status <> 'reversed'
     AND substr(p.received_at, 1, 10) BETWEEN ? AND ?
   GROUP BY p.method ORDER BY amount_minor DESC`).all(actor.orgId, from, to) as Array<{ method: string; count: number; amount_minor: number }>;
}

export async function totalUnallocated(actor: ServiceActor) {
  const db = getDb();
  return await db.prepare(`SELECT COALESCE(SUM(unallocated_minor), 0) AS total, COUNT(*) AS count
   FROM v_payment_balances WHERE org_id = ? AND status <> 'reversed' AND unallocated_minor > 0`).get(actor.orgId) as { total: number; count: number };
}


