import { addDays, getDb, nowIso, todayIso, transaction, type Db } from "@/db";
import { AppError, notFound, validation } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { assertMinor, basisPointsOf, sumMinor } from "@/lib/money";
import { requireCapability, type ServiceActor } from "@/lib/actor";
import { recordAudit } from "@/server/audit";
import { ACCOUNT, nextSequence, type OrganizationRow } from "@/server/orgs";
import { postJournal, reverseJournal } from "@/server/ledger";
import { emitEvent } from "@/server/outbox";
import { escapeLike } from "@/server/customers";

export interface InvoiceListRow {
  id: string;
  customer_id: string;
  customer_name: string;
  number: string;
  issue_date: string;
  due_date: string;
  currency: string;
  status: "draft" | "issued" | "cancelled";
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  paid_minor: number;
  adjusted_minor: number;
  outstanding_minor: number;
  display_status: "draft" | "open" | "partially_paid" | "paid" | "credited" | "overdue" | "cancelled";
  days_overdue: number;
}

export function displayInvoiceStatus(row: {
  status: string;
  due_date: string;
  outstanding_minor: number;
  paid_minor: number;
  total_minor: number;
}): InvoiceListRow["display_status"] {
  if (row.status === "cancelled") return "cancelled";
  if (row.status === "draft") return "draft";
  if (row.outstanding_minor <= 0) {
    return row.paid_minor < row.total_minor ? "credited" : "paid";
  }
  if (row.due_date < todayIso()) return "overdue";
  if (row.paid_minor > 0) return "partially_paid";
  return "open";
}

export function decorateInvoice<T extends {
  status: string;
  due_date: string;
  outstanding_minor: number;
  paid_minor: number;
  total_minor: number;
}>(row: T): T & { display_status: InvoiceListRow["display_status"]; days_overdue: number } {
  const today = todayIso();
  const days = row.due_date < today ? Math.round((Date.parse(today) - Date.parse(row.due_date)) / 86_400_000) : 0;
  return { ...row, display_status: displayInvoiceStatus(row), days_overdue: days };
}

export async function listInvoices(
  actor: ServiceActor,
  query: {
    q?: string;
    status?: string;
    customerId?: string;
    from?: string;
    to?: string;
    sort?: string;
    page: number;
    pageSize: number;
  },
) {
  const db = getDb();
  const conditions = ["b.org_id = ?"];
  const params: unknown[] = [actor.orgId];
  if (query.q) {
    conditions.push("(b.number LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLike(query.q)}%`;
    params.push(pattern, pattern);
  }
  if (query.customerId) {
    conditions.push("b.customer_id = ?");
    params.push(query.customerId);
  }
  if (query.from) {
    conditions.push("b.issue_date >= ?");
    params.push(query.from);
  }
  if (query.to) {
    conditions.push("b.issue_date <= ?");
    params.push(query.to);
  }
  const today = todayIso();
  switch (query.status) {
    case "draft":
      conditions.push("b.status = 'draft'");
      break;
    case "cancelled":
      conditions.push("b.status = 'cancelled'");
      break;
    case "open":
      conditions.push("b.status = 'issued' AND b.outstanding_minor > 0 AND b.due_date >= ?");
      params.push(today);
      break;
    case "overdue":
      conditions.push("b.status = 'issued' AND b.outstanding_minor > 0 AND b.due_date < ?");
      params.push(today);
      break;
    case "paid":
      conditions.push("b.status = 'issued' AND b.outstanding_minor <= 0");
      break;
    case "outstanding":
      conditions.push("b.status = 'issued' AND b.outstanding_minor > 0");
      break;
    case "issued":
      conditions.push("b.status = 'issued'");
      break;
    default:
      break;
  }
  const where = conditions.join(" AND ");
  const total = (
    await db
      .prepare(
        `SELECT COUNT(*) AS c FROM v_invoice_balances b JOIN customers c ON c.id = b.customer_id WHERE ${where}`,
      )
      .get(...params) as { c: number }
  ).c;
  const sortMap: Record<string, string> = {
    due: "b.due_date ASC, b.number ASC",
    due_desc: "b.due_date DESC",
    newest: "b.issue_date DESC, b.number DESC",
    oldest: "b.issue_date ASC",
    amount: "b.total_minor DESC",
    balance: "b.outstanding_minor DESC",
  };
  const order = sortMap[query.sort ?? "newest"] ?? sortMap.newest;
  const rows = await db.prepare(`SELECT b.*, c.name AS customer_name FROM v_invoice_balances b
   JOIN customers c ON c.id = b.customer_id
   WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, query.pageSize, (query.page - 1) * query.pageSize) as InvoiceListRow[];
  return { rows: rows.map(decorateInvoice), total };
}

export interface InvoiceLineInput {
  description: string;
  quantity: number;
  unitPriceMinor: number;
}

export interface CreateInvoiceInput {
  customerId: string;
  number?: string | null;
  issueDate: string;
  dueDate: string;
  taxRateBps?: number;
  notes?: string | null;
  status?: "draft" | "issued";
  lines: InvoiceLineInput[];
}

async function org(db: Db, orgId: string): Promise<OrganizationRow> {
  const row = await db.prepare("SELECT * FROM organizations WHERE id = ?").get(orgId) as
    | OrganizationRow
    | undefined;
  if (!row) throw notFound("Organization");
  return row;
}

export async function createInvoice(actor: ServiceActor, input: CreateInvoiceInput) {
  requireCapability(actor, "invoices:write");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.issueDate) || !/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) {
    throw validation("Dates must use YYYY-MM-DD");
  }
  if (input.dueDate < input.issueDate) throw validation("Due date cannot be before the issue date");
  if (!input.lines.length) throw validation("An invoice needs at least one line");
  if (input.lines.length > 50) throw validation("An invoice supports at most 50 lines");

  const lineAmounts: number[] = [];
  for (const [index, line] of input.lines.entries()) {
    if (!line.description.trim()) throw validation(`Line ${index + 1} needs a description`);
    if (!Number.isInteger(line.quantity) || line.quantity <= 0 || line.quantity > 1_000_000) {
      throw validation(`Line ${index + 1} quantity must be a positive whole number`);
    }
    assertMinor(line.unitPriceMinor, "unit price");
    if (line.unitPriceMinor < 0) throw validation("Unit price cannot be negative");
    const amount = line.quantity * line.unitPriceMinor;
    assertMinor(amount, "line amount");
    lineAmounts.push(amount);
  }
  const subtotal = sumMinor(lineAmounts);
  const taxRateBps = input.taxRateBps ?? 0;
  if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
    throw validation("Tax rate must be between 0% and 100%");
  }
  const tax = basisPointsOf(subtotal, taxRateBps);
  const total = subtotal + tax;
  assertMinor(total, "invoice total");
  if (input.status !== "draft" && total <= 0) throw validation("An issued invoice must have a positive total");

  return await transaction(async (db) => {
    const customer = await db
      .prepare("SELECT id, name, status FROM customers WHERE id = ? AND org_id = ?")
      .get(input.customerId, actor.orgId) as { id: string; name: string; status: string } | undefined;
    if (!customer) throw notFound("Customer");
    if (customer.status === "archived") throw validation("Cannot invoice an archived customer");

    const organization = await org(db, actor.orgId);
    let number = input.number?.trim();
    if (number) {
      if (!/^[A-Za-z0-9][A-Za-z0-9\-/]{1,39}$/.test(number)) {
        throw validation("Invoice number must be 2-40 characters (letters, numbers, - or /)");
      }
      const exists = await db
        .prepare("SELECT 1 FROM invoices WHERE org_id = ? AND number = ?")
        .get(actor.orgId, number);
      if (exists) throw new AppError("conflict", 409, `Invoice number ${number} already exists`);
    } else {
      number = `${organization.invoice_prefix}-${String(await nextSequence(db, actor.orgId, "invoice")).padStart(5, "0")}`;
    }

    const id = newId("inv");
    const now = nowIso();
    const status = input.status ?? "issued";
    await db.prepare(`INSERT INTO invoices
      (id, org_id, customer_id, number, issue_date, due_date, currency, subtotal_minor, tax_minor,
       total_minor, status, notes, created_by, created_at, updated_at, issued_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, NULL)`).run(id,
    actor.orgId,
    customer.id,
    number,
    input.issueDate,
    input.dueDate,
    organization.base_currency,
    subtotal,
    tax,
    total,
    input.notes?.trim() || null,
    actor.userId,
    now,
    now,);
    const insertLine = db.prepare(
      `INSERT INTO invoice_lines
        (id, org_id, invoice_id, line_no, description, quantity, unit_price_minor, amount_minor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [index, line] of input.lines.entries()) {
      await insertLine.run(
        newId("iln"),
        actor.orgId,
        id,
        index + 1,
        line.description.trim(),
        line.quantity,
        line.unitPriceMinor,
        lineAmounts[index],
      );
    }

    if (status === "issued") {
      await db.prepare("UPDATE invoices SET status = 'issued', issued_at = ?, updated_at = ? WHERE id = ?").run(now,
      now,
      id,);
      await postJournal(
        db,
        actor,
        {
          entryDate: input.issueDate,
          memo: `Invoice ${number} — ${customer.name}`,
          sourceType: "invoice",
          sourceId: id,
          lines: [
            { accountCode: ACCOUNT.receivable, debit: total, memo: `Invoice ${number}` },
            { accountCode: ACCOUNT.revenue, credit: subtotal, memo: "Revenue" },
            ...(tax > 0 ? [{ accountCode: ACCOUNT.taxPayable, credit: tax, memo: "Tax" }] : []),
          ],
        },
        { skipAudit: true },
      );
    }

    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: status === "issued" ? "invoice.issued" : "invoice.drafted",
      entityType: "invoice",
      entityId: id,
      summary: `Invoice ${number} ${status === "issued" ? "issued" : "drafted"} for ${customer.name}`,
      metadata: { total, subtotal, tax, status },
    });
    if (status === "issued") {
      await emitEvent(db, actor.orgId, {
        type: "invoice.issued",
        aggregateType: "invoice",
        aggregateId: id,
        dedupeKey: `invoice.issued:${id}`,
        payload: { invoiceId: id, number, total, customerId: customer.id },
      });
    }
    return { id, number };
  });
}

export async function issueInvoice(actor: ServiceActor, invoiceId: string) {
  requireCapability(actor, "invoices:write");
  return await transaction(async (db) => {
    const invoice = await db
      .prepare(
        `SELECT i.*, c.name AS customer_name FROM invoices i JOIN customers c ON c.id = i.customer_id
         WHERE i.id = ? AND i.org_id = ?`,
      )
      .get(invoiceId, actor.orgId) as
      | {
          id: string;
          status: string;
          number: string;
          issue_date: string;
          subtotal_minor: number;
          tax_minor: number;
          total_minor: number;
          customer_name: string;
        }
      | undefined;
    if (!invoice) throw notFound("Invoice");
    if (invoice.status !== "draft") throw new AppError("invalid_transition", 409, "Only draft invoices can be issued");
    if (invoice.total_minor <= 0) throw validation("Cannot issue an invoice with a zero total");
    const now = nowIso();
    await db.prepare("UPDATE invoices SET status = 'issued', issued_at = ?, updated_at = ? WHERE id = ?").run(now,
    now,
    invoiceId,);
    const journal = await postJournal(
      db,
      actor,
      {
        entryDate: invoice.issue_date,
        memo: `Invoice ${invoice.number} — ${invoice.customer_name}`,
        sourceType: "invoice",
        sourceId: invoice.id,
        lines: [
          { accountCode: ACCOUNT.receivable, debit: invoice.total_minor },
          { accountCode: ACCOUNT.revenue, credit: invoice.subtotal_minor },
          ...(invoice.tax_minor > 0
            ? [{ accountCode: ACCOUNT.taxPayable, credit: invoice.tax_minor }]
            : []),
        ],
      },
      { skipAudit: true },
    );
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "invoice.issued",
      entityType: "invoice",
      entityId: invoiceId,
      summary: `Draft invoice ${invoice.number} issued`,
      metadata: { total: invoice.total_minor },
    });
    await emitEvent(db, actor.orgId, {
      type: "invoice.issued",
      aggregateType: "invoice",
      aggregateId: invoiceId,
      dedupeKey: `invoice.issued:${invoiceId}`,
      payload: { invoiceId, number: invoice.number, total: invoice.total_minor },
    });
    return { journalId: journal.id };
  });
}

export async function cancelInvoice(actor: ServiceActor, invoiceId: string, reason: string) {
  requireCapability(actor, "invoices:write");
  const cleanReason = reason.trim();
  if (cleanReason.length < 3) throw validation("Provide a cancellation reason");
  await transaction(async (db) => {
    const invoice = await db
      .prepare("SELECT * FROM invoices WHERE id = ? AND org_id = ?")
      .get(invoiceId, actor.orgId) as
      | {
          id: string;
          status: string;
          number: string;
          total_minor: number;
        }
      | undefined;
    if (!invoice) throw notFound("Invoice");
    if (invoice.status === "cancelled") throw new AppError("invalid_transition", 409, "Invoice is already cancelled");
    if (invoice.status === "issued") {
      const allocated = await db
        .prepare(
          "SELECT COALESCE(SUM(amount_minor), 0) AS total FROM allocations WHERE invoice_id = ? AND reversed_at IS NULL",
        )
        .get(invoiceId) as { total: number };
      const adjusted = await db
        .prepare("SELECT COALESCE(SUM(amount_minor), 0) AS total FROM invoice_adjustments WHERE invoice_id = ? AND reversed_at IS NULL")
        .get(invoiceId) as { total: number };
      if (allocated.total > 0 || adjusted.total > 0) {
        throw new AppError(
          "conflict",
          409,
          "Reverse all payment allocations and credit adjustments before cancelling this invoice",
        );
      }
      const original = await db
        .prepare(
          `SELECT id FROM journal_entries WHERE org_id = ? AND source_type = 'invoice' AND source_id = ? AND status = 'posted'`,
        )
        .get(actor.orgId, invoiceId) as { id: string } | undefined;
      if (original) {
        await reverseJournal(db, actor, original.id, {
          memo: `Cancellation of invoice ${invoice.number}: ${cleanReason}`,
          sourceType: "invoice_cancel",
          sourceId: invoiceId,
          entryDate: todayIso(),
        });
      }
    }
    await db.prepare(`UPDATE invoices SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, updated_at = ?
     WHERE id = ?`).run(nowIso(), cleanReason, nowIso(), invoiceId);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "invoice.cancelled",
      entityType: "invoice",
      entityId: invoiceId,
      summary: `Invoice ${invoice.number} cancelled: ${cleanReason}`,
      metadata: { reason: cleanReason },
    });
    await emitEvent(db, actor.orgId, {
      type: "invoice.cancelled",
      aggregateType: "invoice",
      aggregateId: invoiceId,
      dedupeKey: `invoice.cancelled:${invoiceId}`,
      payload: { invoiceId, number: invoice.number, reason: cleanReason },
    });
  });
}

export async function adjustInvoice(
  actor: ServiceActor,
  invoiceId: string,
  amountMinor: number,
  reason: string,
) {
  requireCapability(actor, "invoices:write");
  assertMinor(amountMinor);
  if (amountMinor <= 0) throw validation("Adjustment amount must be greater than zero");
  const cleanReason = reason.trim();
  if (cleanReason.length < 3) throw validation("Provide an adjustment reason");
  return await transaction(async (db) => {
    const invoice = await db
      .prepare(
        `SELECT i.*, c.name AS customer_name FROM invoices i JOIN customers c ON c.id = i.customer_id
         WHERE i.id = ? AND i.org_id = ?`,
      )
      .get(invoiceId, actor.orgId) as
      | { id: string; number: string; status: string; customer_name: string }
      | undefined;
    if (!invoice) throw notFound("Invoice");
    if (invoice.status !== "issued") throw new AppError("invalid_transition", 409, "Only issued invoices can be adjusted");
    const journal = await postJournal(
      db,
      actor,
      {
        entryDate: todayIso(),
        memo: `Adjustment on invoice ${invoice.number}: ${cleanReason}`,
        sourceType: "invoice_adjustment",
        sourceId: invoiceId,
        lines: [
          { accountCode: ACCOUNT.salesAdjustments, debit: amountMinor },
          { accountCode: ACCOUNT.receivable, credit: amountMinor },
        ],
      },
      { skipAudit: true },
    );
    const id = newId("adj");
    await db.prepare(`INSERT INTO invoice_adjustments
      (id, org_id, invoice_id, amount_minor, reason, journal_id, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, actor.orgId, invoiceId, amountMinor, cleanReason, journal.id, actor.userId, nowIso());
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "invoice.adjusted",
      entityType: "invoice",
      entityId: invoiceId,
      summary: `Invoice ${invoice.number} adjusted by ${amountMinor} minor units: ${cleanReason}`,
      metadata: { amount: amountMinor, reason: cleanReason, journalId: journal.id },
    });
    await emitEvent(db, actor.orgId, {
      type: "invoice.adjusted",
      aggregateType: "invoice",
      aggregateId: invoiceId,
      dedupeKey: `invoice.adjusted:${id}`,
      payload: { invoiceId, amount: amountMinor, adjustmentId: id },
    });
    return { journalId: journal.id, adjustmentId: id };
  });
}

export async function reverseInvoiceAdjustment(
  actor: ServiceActor,
  adjustmentId: string,
  reason: string,
) {
  requireCapability(actor, "invoices:write");
  const clean = reason.trim();
  if (clean.length < 3) throw validation("Provide a reason for reversing the adjustment");
  return await transaction(async (db) => {
    const adjustment = await db
      .prepare(
        `SELECT adj.*, i.number AS invoice_number, i.status AS invoice_status
         FROM invoice_adjustments adj JOIN invoices i ON i.id = adj.invoice_id
         WHERE adj.id = ? AND adj.org_id = ?`,
      )
      .get(adjustmentId, actor.orgId) as
      | {
          id: string;
          invoice_id: string;
          invoice_number: string;
          invoice_status: string;
          amount_minor: number;
          journal_id: string;
          reversed_at: string | null;
        }
      | undefined;
    if (!adjustment) throw notFound("Adjustment");
    if (adjustment.reversed_at) throw new AppError("invalid_transition", 409, "Adjustment is already reversed");
    if (adjustment.invoice_status !== "issued") {
      throw new AppError("invalid_transition", 409, "Only adjustments on issued invoices can be reversed");
    }
    const reversal = await reverseJournal(db, actor, adjustment.journal_id, {
      memo: `Adjustment reversed on invoice ${adjustment.invoice_number}: ${clean}`,
      sourceType: "invoice_adjustment_reversal",
      sourceId: adjustment.id,
    });
    await db.prepare(`UPDATE invoice_adjustments
     SET reversed_at = ?, reversed_by = ?, reversal_reason = ?, reversal_journal_id = ?
     WHERE id = ?`).run(nowIso(), actor.userId, clean, reversal.id, adjustmentId);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "invoice.adjustment_reversed",
      entityType: "invoice_adjustment",
      entityId: adjustmentId,
      summary: `Adjustment on ${adjustment.invoice_number} reversed: ${clean}`,
      metadata: { invoiceId: adjustment.invoice_id, amount: adjustment.amount_minor, journalId: reversal.id },
    });
    await emitEvent(db, actor.orgId, {
      type: "invoice.adjustment_reversed",
      aggregateType: "invoice",
      aggregateId: adjustment.invoice_id,
      dedupeKey: `invoice.adjustment_reversed:${adjustmentId}`,
      payload: { invoiceId: adjustment.invoice_id, adjustmentId, amount: adjustment.amount_minor },
    });
    return { journalId: reversal.id };
  });
}

export async function getInvoice(actor: ServiceActor, invoiceId: string) {
  const db = getDb();
  const invoice = await db
    .prepare(
      `SELECT b.*, c.name AS customer_name, c.email AS customer_email, c.external_ref AS customer_ref
       FROM v_invoice_balances b JOIN customers c ON c.id = b.customer_id
       WHERE b.id = ? AND b.org_id = ?`,
    )
    .get(invoiceId, actor.orgId) as (InvoiceListRow & {
    customer_email: string | null;
    customer_ref: string | null;
  }) | undefined;
  if (!invoice) throw notFound("Invoice");
  const lines = await db.prepare("SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY line_no").all(invoiceId);
  const allocations = await db.prepare(`SELECT al.*, p.reference AS payment_reference, p.received_at, u.name AS created_by_name
   FROM allocations al JOIN payments p ON p.id = al.payment_id JOIN users u ON u.id = al.created_by
   WHERE al.invoice_id = ? ORDER BY al.created_at`).all(invoiceId);
  const adjustments = await db.prepare(`SELECT adj.*, u.name AS created_by_name FROM invoice_adjustments adj
   JOIN users u ON u.id = adj.created_by WHERE adj.invoice_id = ? ORDER BY adj.created_at`).all(invoiceId);
  const journals = await db.prepare(`SELECT j.id, j.number, j.entry_date, j.memo, j.status, j.reversal_of, j.reversed_by_journal_id
   FROM journal_entries j WHERE j.org_id = ? AND (
     (j.source_type = 'invoice' AND j.source_id = ?) OR
     (j.source_type = 'invoice_adjustment' AND j.source_id = ?) OR
     (j.source_type = 'invoice_cancel' AND j.source_id = ?) OR
     (j.source_type = 'invoice_adjustment_reversal' AND j.source_id IN (
       SELECT id FROM invoice_adjustments WHERE invoice_id = ?
     ))
   ) ORDER BY j.number`).all(actor.orgId, invoiceId, invoiceId, invoiceId, invoiceId);
  return { invoice: decorateInvoice(invoice), lines, allocations, adjustments, journals };
}

export async function invoiceAging(actor: ServiceActor) {
  const db = getDb();
  const today = todayIso();
  return await db.prepare(`SELECT
    CASE
      WHEN due_date >= ? THEN 'current'
      WHEN due_date >= ? THEN '1-30'
      WHEN due_date >= ? THEN '31-60'
      WHEN due_date >= ? THEN '61-90'
      ELSE '90+'
    END AS bucket,
    COUNT(*) AS invoice_count,
    SUM(outstanding_minor) AS outstanding_minor
   FROM v_invoice_balances
   WHERE org_id = ? AND status = 'issued' AND outstanding_minor > 0
   GROUP BY bucket`).all(today,
  addDays(today, -30),
  addDays(today, -60),
  addDays(today, -90),
  actor.orgId,) as Array<{ bucket: string; invoice_count: number; outstanding_minor: number }>;
}
