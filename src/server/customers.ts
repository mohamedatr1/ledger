import { getDb, nowIso, todayIso, transaction } from "@/db";
import { AppError, notFound, validation } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { requireCapability, type ServiceActor } from "@/lib/actor";
import { recordAudit } from "@/server/audit";
import { emitEvent } from "@/server/outbox";

export interface CustomerRow {
  id: string;
  org_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  external_ref: string | null;
  billing_address: string | null;
  notes: string | null;
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function normalizeOptional(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

export interface CustomerInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  externalRef?: string | null;
  billingAddress?: string | null;
  notes?: string | null;
}

export async function createCustomer(actor: ServiceActor, input: CustomerInput) {
  requireCapability(actor, "customers:write");
  const name = input.name.trim();
  if (name.length < 2) throw validation("Customer name is too short");
  const email = normalizeOptional(input.email);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw validation("Enter a valid customer email address");
  }
  return await transaction(async (db) => {
    const id = newId("cus");
    const now = nowIso();
    await db.prepare(`INSERT INTO customers
      (id, org_id, name, email, phone, external_ref, billing_address, notes, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`).run(id,
    actor.orgId,
    name,
    email,
    normalizeOptional(input.phone),
    normalizeOptional(input.externalRef),
    normalizeOptional(input.billingAddress),
    normalizeOptional(input.notes),
    now,
    now,);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "customer.created",
      entityType: "customer",
      entityId: id,
      summary: `Customer "${name}" created`,
    });
    await emitEvent(db, actor.orgId, {
      type: "customer.created",
      aggregateType: "customer",
      aggregateId: id,
      dedupeKey: `customer.created:${id}`,
      payload: { customerId: id, name },
    });
    return await db.prepare("SELECT * FROM customers WHERE id = ?").get(id) as CustomerRow;
  });
}

export async function updateCustomer(
  actor: ServiceActor,
  customerId: string,
  input: Partial<CustomerInput> & { status?: "active" | "archived" },
) {
  requireCapability(actor, "customers:write");
  return await transaction(async (db) => {
    const existing = await db.prepare("SELECT * FROM customers WHERE id = ? AND org_id = ?").get(customerId, actor.orgId) as CustomerRow | undefined;
    if (!existing) throw notFound("Customer");
    if (input.status === "archived") {
      const outstanding = await db.prepare(`SELECT COALESCE(SUM(outstanding_minor), 0) AS total FROM v_invoice_balances
       WHERE customer_id = ? AND org_id = ? AND status = 'issued'`).get(customerId, actor.orgId) as { total: number };
      if (outstanding.total > 0) {
        throw new AppError(
          "conflict",
          409,
          "This customer has an outstanding balance and cannot be archived",
        );
      }
    }
    const email = input.email === undefined ? existing.email : normalizeOptional(input.email);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw validation("Enter a valid customer email address");
    }
    const name = input.name === undefined ? existing.name : input.name.trim();
    if (name.length < 2) throw validation("Customer name is too short");
    await db.prepare(`UPDATE customers SET name = ?, email = ?, phone = ?, external_ref = ?, billing_address = ?,
      notes = ?, status = ?, updated_at = ? WHERE id = ? AND org_id = ?`).run(name,
    email,
    input.phone === undefined ? existing.phone : normalizeOptional(input.phone),
    input.externalRef === undefined ? existing.external_ref : normalizeOptional(input.externalRef),
    input.billingAddress === undefined
      ? existing.billing_address
      : normalizeOptional(input.billingAddress),
    input.notes === undefined ? existing.notes : normalizeOptional(input.notes),
    input.status ?? existing.status,
    nowIso(),
    customerId,
    actor.orgId,);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "customer.updated",
      entityType: "customer",
      entityId: customerId,
      summary: `Customer "${name}" updated`,
    });
    return await db.prepare("SELECT * FROM customers WHERE id = ? AND org_id = ?").get(customerId, actor.orgId) as CustomerRow;
  });
}

export async function customerOptions(actor: ServiceActor) {
  const db = getDb();
  return await db.prepare("SELECT id, name, external_ref FROM customers WHERE org_id = ? AND status = 'active' ORDER BY name LIMIT 1000").all(actor.orgId) as Array<{ id: string; name: string; external_ref: string | null }>;
}

export interface CustomerListRow extends CustomerRow {
  outstanding_minor: number;
  overdue_minor: number;
  unapplied_minor: number;
  open_invoices: number;
  invoice_count: number;
  last_activity: string | null;
}

export async function listCustomers(
  actor: ServiceActor,
  query: {
    q?: string;
    status?: string;
    sort?: string;
    page: number;
    pageSize: number;
  },
) {
  const db = getDb();
  const conditions = ["c.org_id = ?"];
  const params: unknown[] = [actor.orgId];
  if (query.q) {
    conditions.push("(c.name LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\' OR c.external_ref LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLike(query.q)}%`;
    params.push(pattern, pattern, pattern);
  }
  if (query.status === "active" || query.status === "archived") {
    conditions.push("c.status = ?");
    params.push(query.status);
  }
  const where = conditions.join(" AND ");
  const total = (
    await db.prepare(`SELECT COUNT(*) AS c FROM customers c WHERE ${where}`).get(...params) as { c: number }
  ).c;

  const sortMap: Record<string, string> = {
    name: "c.name ASC",
    newest: "c.created_at DESC",
    balance: "outstanding_minor DESC",
    oldest: "c.created_at ASC",
  };
  const order = sortMap[query.sort ?? "newest"] ?? sortMap.newest;
  const rows = await db.prepare(`WITH allocated AS (
     SELECT invoice_id, SUM(amount_minor) AS total
     FROM allocations WHERE reversed_at IS NULL GROUP BY invoice_id
   ),
   adjusted AS (
     SELECT invoice_id, SUM(amount_minor) AS total
     FROM invoice_adjustments GROUP BY invoice_id
   ),
   invoice_balances AS (
     SELECT i.customer_id,
       SUM(i.total_minor - COALESCE(a.total, 0) - COALESCE(adj.total, 0)) AS outstanding_minor,
       SUM(CASE WHEN i.due_date < ? THEN i.total_minor - COALESCE(a.total, 0) - COALESCE(adj.total, 0) ELSE 0 END) AS overdue_minor,
       SUM(CASE WHEN i.total_minor - COALESCE(a.total, 0) - COALESCE(adj.total, 0) > 0 THEN 1 ELSE 0 END) AS open_invoices
     FROM invoices i
     LEFT JOIN allocated a ON a.invoice_id = i.id
     LEFT JOIN adjusted adj ON adj.invoice_id = i.id
     WHERE i.status = 'issued'
     GROUP BY i.customer_id
   ),
   payment_allocated AS (
     SELECT payment_id, SUM(amount_minor) AS total
     FROM allocations WHERE reversed_at IS NULL GROUP BY payment_id
   ),
   payment_refunded AS (
     SELECT payment_id, SUM(amount_minor) AS total FROM refunds GROUP BY payment_id
   ),
   payment_balances AS (
     SELECT p.customer_id,
       SUM(p.amount_minor - COALESCE(pa.total, 0) - COALESCE(pr.total, 0)) AS unapplied_minor
     FROM payments p
     LEFT JOIN payment_allocated pa ON pa.payment_id = p.id
     LEFT JOIN payment_refunded pr ON pr.payment_id = p.id
     WHERE p.status <> 'reversed' AND p.customer_id IS NOT NULL
     GROUP BY p.customer_id
   ),
   last_activity AS (
     SELECT customer_id, MAX(activity) AS activity FROM (
       SELECT customer_id, MAX(issue_date) AS activity FROM invoices
       WHERE status = 'issued' GROUP BY customer_id
       UNION ALL
       SELECT customer_id, MAX(substr(received_at, 1, 10)) AS activity FROM payments
       WHERE customer_id IS NOT NULL GROUP BY customer_id
     ) GROUP BY customer_id
   )
   SELECT c.*,
     COALESCE(ib.outstanding_minor, 0) AS outstanding_minor,
     COALESCE(ib.overdue_minor, 0) AS overdue_minor,
     COALESCE(pb.unapplied_minor, 0) AS unapplied_minor,
     COALESCE(ib.open_invoices, 0) AS open_invoices,
     (SELECT COUNT(*) FROM invoices i2 WHERE i2.customer_id = c.id) AS invoice_count,
     la.activity AS last_activity
   FROM customers c
   LEFT JOIN invoice_balances ib ON ib.customer_id = c.id
   LEFT JOIN payment_balances pb ON pb.customer_id = c.id
   LEFT JOIN last_activity la ON la.customer_id = c.id
   WHERE ${where}
   ORDER BY ${order}
   LIMIT ? OFFSET ?`).all(todayIso(), ...params, query.pageSize, (query.page - 1) * query.pageSize) as CustomerListRow[];
  return { rows, total };
}

export async function getCustomer(actor: ServiceActor, customerId: string) {
  const db = getDb();
  const customer = await db.prepare("SELECT * FROM customers WHERE id = ? AND org_id = ?").get(customerId, actor.orgId) as CustomerRow | undefined;
  if (!customer) throw notFound("Customer");
  const totals = await db.prepare(`SELECT
    COALESCE(SUM(CASE WHEN status = 'issued' THEN total_minor ELSE 0 END), 0) AS invoiced_minor,
    COALESCE(SUM(CASE WHEN status = 'issued' THEN paid_minor ELSE 0 END), 0) AS paid_minor,
    COALESCE(SUM(CASE WHEN status = 'issued' THEN adjusted_minor ELSE 0 END), 0) AS adjusted_minor,
    COALESCE(SUM(CASE WHEN status = 'issued' THEN outstanding_minor ELSE 0 END), 0) AS outstanding_minor,
    COALESCE(SUM(CASE WHEN status = 'issued' AND due_date < ? THEN outstanding_minor ELSE 0 END), 0) AS overdue_minor
   FROM v_invoice_balances WHERE customer_id = ? AND org_id = ?`).get(todayIso(), customerId, actor.orgId) as {
    invoiced_minor: number;
    paid_minor: number;
    adjusted_minor: number;
    outstanding_minor: number;
    overdue_minor: number;
  };
  const unapplied = await db.prepare(`SELECT COALESCE(SUM(unallocated_minor), 0) AS total, COUNT(*) AS count
   FROM v_payment_balances WHERE customer_id = ? AND org_id = ? AND status <> 'reversed'
     AND unallocated_minor > 0`).get(customerId, actor.orgId) as { total: number; count: number };
  const invoices = await db.prepare(`SELECT b.* FROM v_invoice_balances b
   WHERE b.customer_id = ? AND b.org_id = ? ORDER BY b.issue_date DESC LIMIT 25`).all(customerId, actor.orgId) as Record<string, unknown>[];
  const payments = await db.prepare(`SELECT pb.*, p.reference, p.method, p.source FROM v_payment_balances pb
   JOIN payments p ON p.id = pb.id
   WHERE pb.customer_id = ? AND pb.org_id = ? ORDER BY pb.received_at DESC LIMIT 25`).all(customerId, actor.orgId) as Record<string, unknown>[];
  return { customer, totals, unapplied, invoices, payments };
}

export interface StatementEvent {
  date: string;
  sort_key: string;
  type: "invoice" | "payment_allocation" | "adjustment" | "cancellation" | "allocation_reversal";
  reference: string;
  description: string;
  debit_minor: number;
  credit_minor: number;
  balance_minor: number;
}

export async function customerStatement(
  actor: ServiceActor,
  customerId: string,
  range: { from?: string; to?: string } = {},
) {
  const db = getDb();
  const customer = await db.prepare("SELECT * FROM customers WHERE id = ? AND org_id = ?").get(customerId, actor.orgId) as CustomerRow | undefined;
  if (!customer) throw notFound("Customer");

  const invoices = await db.prepare(`SELECT id, number, issue_date, total_minor, status, cancelled_at FROM invoices
   WHERE customer_id = ? AND org_id = ? AND status <> 'draft'`).all(customerId, actor.orgId) as Array<{
    id: string;
    number: string;
    issue_date: string;
    total_minor: number;
    status: string;
    cancelled_at: string | null;
  }>;

  const allocations = await db.prepare(`SELECT al.id, al.amount_minor, al.created_at, al.reversed_at, i.number,
          p.reference, p.id AS payment_id
   FROM allocations al
   JOIN invoices i ON i.id = al.invoice_id
   JOIN payments p ON p.id = al.payment_id
   WHERE al.org_id = ? AND i.customer_id = ?`).all(actor.orgId, customerId) as Array<{
    id: string;
    amount_minor: number;
    created_at: string;
    reversed_at: string | null;
    number: string;
    reference: string | null;
    payment_id: string;
  }>;

  const adjustments = await db.prepare(`SELECT adj.id, adj.amount_minor, adj.reason, adj.created_at, i.number
   FROM invoice_adjustments adj JOIN invoices i ON i.id = adj.invoice_id
   WHERE adj.org_id = ? AND i.customer_id = ?`).all(actor.orgId, customerId) as Array<{
    id: string;
    amount_minor: number;
    reason: string;
    created_at: string;
    number: string;
  }>;

  const events: Omit<StatementEvent, "balance_minor">[] = [];
  for (const inv of invoices) {
    events.push({
      date: inv.issue_date,
      sort_key: `${inv.issue_date}T00:00:00.000Z#0`,
      type: "invoice",
      reference: inv.number,
      description: "Invoice issued",
      debit_minor: inv.total_minor,
      credit_minor: 0,
    });
    if (inv.status === "cancelled" && inv.cancelled_at) {
      events.push({
        date: inv.cancelled_at.slice(0, 10),
        sort_key: `${inv.cancelled_at.slice(0, 10)}T23:59:59.000Z#1`,
        type: "cancellation",
        reference: inv.number,
        description: "Invoice cancelled",
        debit_minor: 0,
        credit_minor: inv.total_minor,
      });
    }
  }
  for (const al of allocations) {
    events.push({
      date: al.created_at.slice(0, 10),
      sort_key: `${al.created_at}#2`,
      type: "payment_allocation",
      reference: `${al.number} / ${al.reference ?? al.payment_id.slice(-6)}`,
      description: "Payment applied",
      debit_minor: 0,
      credit_minor: al.amount_minor,
    });
    if (al.reversed_at) {
      events.push({
        date: al.reversed_at.slice(0, 10),
        sort_key: `${al.reversed_at}#3`,
        type: "allocation_reversal",
        reference: `${al.number} / ${al.reference ?? al.payment_id.slice(-6)}`,
        description: "Payment application reversed",
        debit_minor: al.amount_minor,
        credit_minor: 0,
      });
    }
  }
  for (const adj of adjustments) {
    events.push({
      date: adj.created_at.slice(0, 10),
      sort_key: `${adj.created_at}#4`,
      type: "adjustment",
      reference: adj.number,
      description: `Adjustment: ${adj.reason}`,
      debit_minor: 0,
      credit_minor: adj.amount_minor,
    });
  }

  events.sort((a, b) => (a.sort_key < b.sort_key ? -1 : a.sort_key > b.sort_key ? 1 : 0));
  let running = 0;
  const withBalance: StatementEvent[] = events.map((event) => {
    running += event.debit_minor - event.credit_minor;
    return { ...event, balance_minor: running };
  });

  const from = range.from;
  const to = range.to ?? todayIso();
  const opening = withBalance
    .filter((e) => (from ? e.date < from : false))
    .reduce((acc, e) => acc + e.debit_minor - e.credit_minor, 0);
  const rows = withBalance.filter((e) => e.date <= to && (!from || e.date >= from));

  const unapplied = await db.prepare(`SELECT COALESCE(SUM(unallocated_minor), 0) AS total FROM v_payment_balances
   WHERE customer_id = ? AND org_id = ? AND status <> 'reversed'`).get(customerId, actor.orgId) as { total: number };

  return {
    customer,
    opening_minor: opening,
    closing_minor: opening + rows.reduce((acc, r) => acc + r.debit_minor - r.credit_minor, 0),
    rows,
    unapplied_minor: unapplied.total,
    range: { from: from ?? null, to },
    generated_at: nowIso(),
  };
}

