import { getDb, nowIso, todayIso, transaction } from "@/db";
import { AppError, notFound, validation } from "@/lib/errors";
import { newId, sha256Hex } from "@/lib/ids";
import { requireCapability, type ServiceActor } from "@/lib/actor";
import { normalizeText } from "@/lib/statementParsing";
import { recordAudit } from "@/server/audit";
import { emitEvent } from "@/server/outbox";
import { getOrganization, parseSettings, type OrgSettings } from "@/server/orgs";
import { escapeLike } from "@/server/customers";
import { recordPayment } from "@/server/payments";

export const RECON_ALGORITHM = "ledger-recon-v1";

export interface StatementRow {
  id: string;
  org_id: string;
  import_id: string;
  row_number: number;
  txn_date: string;
  description: string;
  amount_minor: number;
  currency: string;
  external_ref: string | null;
  counterparty: string | null;
  fingerprint: string;
  status: "unmatched" | "matched" | "excluded";
  duplicate_of_id: string | null;
  raw_json: string;
  created_at: string;
  matched_at: string | null;
  import_filename?: string;
}

interface CandidatePayment {
  id: string;
  customer_id: string | null;
  customer_name: string | null;
  amount_minor: number;
  currency: string;
  received_at: string;
  reference: string | null;
  external_id: string | null;
  method: string;
  source: string;
  status: string;
  refunded_minor: number;
  reconciled_minor: number;
  available_for_reconciliation: number;
}

export interface Reason {
  code: string;
  label: string;
  weight: number;
}

export interface Candidate {
  paymentId: string;
  score: number;
  paymentAmountMinor: number;
  availableMinor: number;
  amountDifferenceMinor: number;
  dateDifferenceDays: number;
  customerName: string | null;
  reference: string | null;
  method: string;
  source: string;
  receivedAt: string;
  reasons: Reason[];
  exactAmount: boolean;
  referenceExact: boolean;
  duplicateSuspicion: boolean;
  autoEligible: boolean;
}

export interface SplitSuggestion {
  matches: Array<{ paymentId: string; amountMinor: number; reference: string | null; customerName: string | null }>;
  score: number;
  reasons: Reason[];
}

export interface CandidateSet {
  transaction: StatementRow;
  candidates: Candidate[];
  splits: SplitSuggestion[];
  autoEligibleCandidateId: string | null;
  duplicateTransactions: Array<{ id: string; txn_date: string; description: string; amount_minor: number; status: string }>;
  settings: OrgSettings;
  confirmed: {
    attemptId: string;
    score: number;
    matchType: string;
    matches: Array<{ paymentId: string; amountMinor: number }>;
    confirmedAt: string;
  } | null;
}

function daysDiff(a: string, b: string): number {
  return Math.round(
    (Date.parse(`${b.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / 86_400_000,
  );
}

function refTokens(text: string): string[] {
  return (text.match(/[A-Za-z0-9][A-Za-z0-9\-_/]{3,}/g) ?? []).map((t) => normalizeText(t));
}

function scoreCandidate(
  txn: StatementRow,
  payment: CandidatePayment,
  settings: OrgSettings,
  duplicateSuspicion: boolean,
): Candidate {
  const reasons: Reason[] = [];
  let score = 0;
  const amountDiff = payment.available_for_reconciliation - Math.abs(txn.amount_minor);
  const exactAmount = payment.available_for_reconciliation === Math.abs(txn.amount_minor);
  if (exactAmount) {
    score += 50;
    reasons.push({ code: "amount_exact", label: "Amount matches exactly", weight: 50 });
  } else if (payment.available_for_reconciliation < Math.abs(txn.amount_minor)) {
    const ratio = payment.available_for_reconciliation / Math.abs(txn.amount_minor);
    const weight = ratio >= 0.4 ? 22 : 8;
    score += weight;
    reasons.push({
      code: "amount_partial",
      label: `Payment covers ${Math.round(ratio * 100)}% of the statement amount`,
      weight,
    });
  } else {
    const ratio = (payment.available_for_reconciliation - Math.abs(txn.amount_minor)) / payment.available_for_reconciliation;
    const weight = ratio <= 0.25 ? 12 : 4;
    score += weight;
    reasons.push({
      code: "amount_overpayment",
      label: `Payment exceeds the statement amount by ${Math.round(ratio * 100)}%`,
      weight,
    });
  }

  const diffDays = Math.abs(daysDiff(txn.txn_date, payment.received_at.slice(0, 10)));
  if (diffDays === 0) {
    score += 10;
    reasons.push({ code: "date_same_day", label: "Same day as the statement transaction", weight: 10 });
  } else if (diffDays <= settings.dateToleranceDays) {
    score += 7;
    reasons.push({
      code: "date_within_tolerance",
      label: `${diffDays} day(s) apart, within the ${settings.dateToleranceDays}-day tolerance`,
      weight: 7,
    });
  } else if (diffDays <= settings.dateToleranceDays * 2) {
    score += 3;
    reasons.push({ code: "date_near", label: `${diffDays} days apart`, weight: 3 });
  } else if (diffDays <= 14) {
    score += 1;
    reasons.push({ code: "date_far", label: `${diffDays} days apart — outside tolerance`, weight: 1 });
  } else {
    score -= 8;
    reasons.push({ code: "date_very_far", label: `${diffDays} days apart — strong mismatch`, weight: -8 });
  }

  const txnRef = normalizeText(txn.external_ref ?? "");
  const paymentRefs = [normalizeText(payment.reference ?? ""), normalizeText(payment.external_id ?? "")].filter(
    Boolean,
  );
  const txnTokens = refTokens(txn.description);
  // "Exact" reference match is defined narrowly: the statement transaction's
  // reference field equals the payment's reference or external id (both
  // normalised). A payment reference merely appearing inside the statement
  // description is supporting evidence (+12) but is NOT an exact match, so it
  // can never satisfy the auto-reconciliation exactness gate on its own.
  let referenceExact = false;
  if (txnRef && paymentRefs.includes(txnRef)) {
    referenceExact = true;
    score += 25;
    reasons.push({ code: "reference_exact", label: "Reference matches exactly", weight: 25 });
  } else if (txnRef && paymentRefs.some((ref) => ref && (ref.includes(txnRef) || txnRef.includes(ref)))) {
    score += 14;
    reasons.push({ code: "reference_partial", label: "Reference partially matches", weight: 14 });
  } else {
    const shared = paymentRefs.find((ref) => ref.length >= 4 && txnTokens.includes(ref));
    if (shared) {
      score += 12;
      reasons.push({
        code: "reference_in_description",
        label: "Payment reference appears in the description",
        weight: 12,
      });
    }
  }

  const txnName = normalizeText(txn.counterparty ?? "");
  const customerName = normalizeText(payment.customer_name ?? "");
  let nameMatch = false;
  if (txnName && customerName) {
    const txnWords = new Set(txnName.split(" ").filter((w) => w.length > 2));
    const customerWords = customerName.split(" ").filter((w) => w.length > 2);
    if (customerWords.length > 0 && customerWords.every((w) => txnWords.has(w))) {
      score += 10;
      nameMatch = true;
      reasons.push({ code: "customer_name", label: "Counterparty matches the customer", weight: 10 });
    } else if (customerWords.some((w) => txnWords.has(w))) {
      score += 5;
      nameMatch = true;
      reasons.push({ code: "customer_name_partial", label: "Counterparty partially matches the customer", weight: 5 });
    }
  }

  if (payment.source === "provider") {
    score += 2;
    reasons.push({ code: "provider_payment", label: "Recorded from a payment provider", weight: 2 });
  }
  if (payment.reconciled_minor > 0) {
    score -= 5;
    reasons.push({ code: "partially_reconciled", label: "Payment is already partly reconciled", weight: -5 });
  }
  if (duplicateSuspicion) {
    score -= 20;
    reasons.push({
      code: "duplicate_suspicion",
      label: "A similar statement transaction already exists",
      weight: -20,
    });
  }

  const finalScore = Math.max(0, Math.min(100, score));
  return {
    paymentId: payment.id,
    score: finalScore,
    paymentAmountMinor: payment.amount_minor,
    availableMinor: payment.available_for_reconciliation,
    amountDifferenceMinor: amountDiff,
    dateDifferenceDays: diffDays,
    customerName: payment.customer_name,
    reference: payment.reference,
    method: payment.method,
    source: payment.source,
    receivedAt: payment.received_at,
    reasons,
    exactAmount,
    referenceExact,
    duplicateSuspicion,
    autoEligible: false,
  };
}

async function candidatePayments(actor: ServiceActor, txn: StatementRow): Promise<CandidatePayment[]> {
  const db = getDb();
  return await db.prepare(`SELECT p.id, p.customer_id, c.name AS customer_name, p.amount_minor, p.currency, p.received_at,
          p.reference, p.external_id, p.method, p.source, p.status,
          pb.refunded_minor,
          COALESCE((SELECT SUM(rm.amount_minor) FROM reconciliation_matches rm
            JOIN reconciliation_attempts ra ON ra.id = rm.attempt_id
            WHERE rm.payment_id = p.id AND ra.status = 'confirmed'), 0) AS reconciled_minor,
          p.amount_minor - pb.refunded_minor
            - COALESCE((SELECT SUM(rm.amount_minor) FROM reconciliation_matches rm
                JOIN reconciliation_attempts ra ON ra.id = rm.attempt_id
                WHERE rm.payment_id = p.id AND ra.status = 'confirmed'), 0) AS available_for_reconciliation
   FROM payments p
   JOIN v_payment_balances pb ON pb.id = p.id
   LEFT JOIN customers c ON c.id = p.customer_id
   WHERE p.org_id = ? AND p.currency = ? AND p.status <> 'reversed'
     AND p.amount_minor - pb.refunded_minor
       - COALESCE((SELECT SUM(rm.amount_minor) FROM reconciliation_matches rm
           JOIN reconciliation_attempts ra ON ra.id = rm.attempt_id
           WHERE rm.payment_id = p.id AND ra.status = 'confirmed'), 0) > 0
     AND abs((substr(p.received_at, 1, 10)::date - ?::date)) <= 60
   ORDER BY p.received_at DESC
   LIMIT 500`).all(actor.orgId, txn.currency, txn.txn_date) as CandidatePayment[];
}

function findSplits(txn: StatementRow, payments: CandidatePayment[], settings: OrgSettings): SplitSuggestion[] {
  if (txn.amount_minor <= 0) return [];
  const target = txn.amount_minor;
  const eligible = payments.filter(
    (p) =>
      p.customer_id &&
      Math.abs(daysDiff(txn.txn_date, p.received_at.slice(0, 10))) <= settings.dateToleranceDays + 3 &&
      p.available_for_reconciliation < target,
  );
  const byCustomer = new Map<string, CandidatePayment[]>();
  for (const p of eligible) {
    const list = byCustomer.get(p.customer_id!) ?? [];
    if (list.length < 6) list.push(p);
    byCustomer.set(p.customer_id!, list);
  }
  const suggestions: SplitSuggestion[] = [];
  for (const [, group] of byCustomer) {
    if (group.length < 2) continue;
    const sorted = group.sort((a, b) => b.available_for_reconciliation - a.available_for_reconciliation);
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        if (sorted[i].available_for_reconciliation + sorted[j].available_for_reconciliation === target) {
          suggestions.push(buildSplit([sorted[i], sorted[j]], txn, settings));
        }
        for (let k = j + 1; k < sorted.length; k += 1) {
          if (
            sorted[i].available_for_reconciliation +
              sorted[j].available_for_reconciliation +
              sorted[k].available_for_reconciliation ===
            target
          ) {
            suggestions.push(buildSplit([sorted[i], sorted[j], sorted[k]], txn, settings));
          }
          if (suggestions.length > 20) break;
        }
        if (suggestions.length > 20) break;
      }
      if (suggestions.length > 20) break;
    }
  }
  return suggestions.sort((a, b) => b.score - a.score).slice(0, 3);
}

function buildSplit(group: CandidatePayment[], txn: StatementRow, settings: OrgSettings): SplitSuggestion {
  const avgDate = group.reduce(
    (acc, p) => acc + Math.abs(daysDiff(txn.txn_date, p.received_at.slice(0, 10))),
    0,
  ) / group.length;
  let score = 62;
  const reasons: Reason[] = [
    { code: "split_sum", label: "Selected payments sum exactly to the statement amount", weight: 30 },
    { code: "split_customer", label: "All payments belong to the same customer", weight: 15 },
  ];
  if (avgDate === 0) {
    score += 8;
    reasons.push({ code: "split_same_day", label: "Payments are on the same day", weight: 8 });
  } else if (avgDate <= settings.dateToleranceDays) {
    score += 4;
    reasons.push({ code: "split_near_date", label: "Payments are within the date tolerance", weight: 4 });
  }
  if (group.length === 2) {
    score += 3;
    reasons.push({ code: "split_simple", label: "Two-way split", weight: 3 });
  }
  return {
    matches: group.map((p) => ({
      paymentId: p.id,
      amountMinor: p.available_for_reconciliation,
      reference: p.reference,
      customerName: p.customer_name,
    })),
    score: Math.min(90, score),
    reasons,
  };
}

export async function getCandidates(actor: ServiceActor, statementId: string) {
  requireCapability(actor, "reconciliation:read");
  const db = getDb();
  const txn = await db.prepare(`SELECT st.*, i.filename AS import_filename FROM statement_transactions st
   JOIN statement_imports i ON i.id = st.import_id
   WHERE st.id = ? AND st.org_id = ?`).get(statementId, actor.orgId) as StatementRow | undefined;
  if (!txn) throw notFound("Statement transaction");
  const settings = parseSettings((await getOrganization(actor)).settings_json);

  const duplicates = await db.prepare(`SELECT id, txn_date, description, amount_minor, status FROM statement_transactions
   WHERE org_id = ? AND fingerprint = ? AND id <> ?`).all(actor.orgId, txn.fingerprint, txn.id) as CandidateSet["duplicateTransactions"];
  const duplicateSuspicion = duplicates.length > 0;

  let candidates: Candidate[] = [];
  let splits: SplitSuggestion[] = [];
  if (txn.amount_minor > 0) {
    const payments = await candidatePayments(actor, txn);
    candidates = payments
      .map((p) => scoreCandidate(txn, p, settings, duplicateSuspicion))
      .filter((c) => c.score >= 30)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);
    const margin = candidates.length > 1 ? candidates[0].score - candidates[1].score : 100;
    for (const candidate of candidates) {
      candidate.autoEligible =
        settings.autoReconcileEnabled &&
        candidate.score >= settings.autoReconcileMinScore &&
        candidate.exactAmount &&
        candidate.referenceExact &&
        !candidate.duplicateSuspicion &&
        candidate.dateDifferenceDays <= settings.dateToleranceDays &&
        margin >= 10;
    }
    splits = findSplits(txn, payments, settings);
  }

  const confirmed = await db.prepare(`SELECT ra.id, ra.score, ra.match_type, ra.decided_at,
    (SELECT json_agg(json_build_object('paymentId', rm.payment_id, 'amountMinor', rm.amount_minor))::text
     FROM reconciliation_matches rm WHERE rm.attempt_id = ra.id) AS matches
   FROM reconciliation_attempts ra
   WHERE ra.statement_transaction_id = ? AND ra.status = 'confirmed'`).get(txn.id) as
    | { id: string; score: number; match_type: string; decided_at: string; matches: string }
    | undefined;

  return {
    transaction: txn,
    candidates,
    splits,
    autoEligibleCandidateId: candidates.find((c) => c.autoEligible)?.paymentId ?? null,
    duplicateTransactions: duplicates,
    settings,
    confirmed: confirmed
      ? {
          attemptId: confirmed.id,
          score: confirmed.score,
          matchType: confirmed.match_type,
          matches: (JSON.parse(confirmed.matches) as Array<{ paymentId: string; amountMinor: number }>) ?? [],
          confirmedAt: confirmed.decided_at,
        }
      : null,
  };
}

/**
 * Public confirmation path used by the API and UI. The origin is always
 * "manual": callers cannot tag a human confirmation as automatic.
 */
export async function confirmReconciliation(
  actor: ServiceActor,
  input: {
    statementTransactionId: string;
    matches: Array<{ paymentId: string; amountMinor: number }>;
    notes?: string | null;
    acknowledgeDuplicate?: boolean;
  },
) {
  return await confirmReconciliationWithOrigin(actor, input, "manual");
}

/**
 * Internal confirmation implementation. Only code inside this module may
 * choose the origin; the auto-reconcile path below passes "auto".
 */
async function confirmReconciliationWithOrigin(
  actor: ServiceActor,
  input: {
    statementTransactionId: string;
    matches: Array<{ paymentId: string; amountMinor: number }>;
    notes?: string | null;
    acknowledgeDuplicate?: boolean;
  },
  origin: "manual" | "auto",
) {
  requireCapability(actor, "reconciliation:write");
  if (!input.matches.length) throw validation("Select at least one payment to reconcile");
  if (input.matches.length > 10) throw validation("Too many payments in one reconciliation");
  return await transaction(async (db) => {
    const txn = await db.prepare("SELECT * FROM statement_transactions WHERE id = ? AND org_id = ?").get(input.statementTransactionId, actor.orgId) as StatementRow | undefined;
    if (!txn) throw notFound("Statement transaction");
    if (txn.status === "matched") {
      throw new AppError("conflict", 409, "This statement transaction is already reconciled");
    }
    if (txn.status === "excluded") {
      throw new AppError("invalid_transition", 409, "Excluded transactions cannot be reconciled");
    }
    if (txn.amount_minor <= 0) throw validation("Only inflow transactions can be reconciled against payments");

    const duplicate = await db.prepare("SELECT id FROM statement_transactions WHERE org_id = ? AND fingerprint = ? AND id <> ? LIMIT 1").get(actor.orgId, txn.fingerprint, txn.id) as { id: string } | undefined;
    if (duplicate && !input.acknowledgeDuplicate) {
      throw new AppError(
        "conflict",
        409,
        "This transaction looks like a duplicate. Confirm that you have reviewed it before reconciling.",
        { duplicateTransactionId: duplicate.id },
      );
    }

    const total = input.matches.reduce((acc, m) => acc + m.amountMinor, 0);
    if (input.matches.some((m) => !Number.isSafeInteger(m.amountMinor) || m.amountMinor <= 0)) {
      throw validation("Each match needs a positive integer amount");
    }
    if (total !== txn.amount_minor) {
      throw new AppError(
        "validation_error",
        422,
        `Matches must sum exactly to the statement amount (${txn.amount_minor}); received ${total}`,
      );
    }

    const uniquePaymentIds = new Set(input.matches.map((m) => m.paymentId));
    if (uniquePaymentIds.size !== input.matches.length) {
      throw validation("A payment can only appear once in a reconciliation");
    }

    const paymentRows: Array<{
      id: string;
      amount_minor: number;
      currency: string;
      status: string;
      method: string;
      source: string;
      reference: string | null;
      external_id: string | null;
      customer_id: string | null;
      received_at: string;
      refunded_minor: number;
      reconciled_minor: number;
      available_for_reconciliation: number;
    }> = [];
    for (const match of input.matches) {
      const payment = await db.prepare(`SELECT p.id, p.amount_minor, p.currency, p.status, p.method, p.source, p.reference, p.external_id, p.customer_id, p.received_at,
        COALESCE(pb.refunded_minor, 0) AS refunded_minor
       FROM payments p LEFT JOIN v_payment_balances pb ON pb.id = p.id
       WHERE p.id = ? AND p.org_id = ?`).get(match.paymentId, actor.orgId) as
        | {
            id: string;
            amount_minor: number;
            currency: string;
            status: string;
            method: string;
            source: string;
            reference: string | null;
            external_id: string | null;
            customer_id: string | null;
            received_at: string;
            refunded_minor: number;
          }
        | undefined;
      if (!payment) throw notFound("Payment");
      if (payment.status === "reversed") throw validation("A reversed payment cannot be reconciled");
      if (payment.currency !== txn.currency) throw validation("Payment currency differs from the statement");
      const alreadyMatched = await db.prepare(`SELECT COALESCE(SUM(rm.amount_minor), 0) AS total FROM reconciliation_matches rm
       JOIN reconciliation_attempts ra ON ra.id = rm.attempt_id
       WHERE rm.payment_id = ? AND ra.status = 'confirmed'`).get(payment.id) as { total: number };
      const available = payment.amount_minor - payment.refunded_minor - alreadyMatched.total;
      if (match.amountMinor > available) {
        throw new AppError(
          "conflict",
          409,
          `Payment ${payment.reference ?? payment.id} only has ${Math.max(0, available)} minor units left to reconcile`,
        );
      }
      // Carry the real balances into scoring so the recorded score is the
      // score the user saw for this payment at confirmation time (amount
      // already refunded or reconciled elsewhere must not look available).
      paymentRows.push({
        ...payment,
        reconciled_minor: alreadyMatched.total,
        available_for_reconciliation: Math.max(0, available),
      });
    }

    const settings = parseSettings(
      (await db.prepare("SELECT settings_json FROM organizations WHERE id = ?").get(actor.orgId) as {
        settings_json: string;
      }).settings_json,
    );
    const txnView: StatementRow = { ...txn, status: txn.status };
    const scored: Candidate[] = [];
    for (const p of paymentRows) {
      const customer = await db
        .prepare("SELECT name FROM customers WHERE id = ?")
        .get<{ name: string }>(p.customer_id ?? "");
      scored.push(
        scoreCandidate(
          txnView,
          {
            ...p,
            customer_name: customer?.name ?? null,
          },
          settings,
          false,
        ),
      );
    }
    const score =
      input.matches.length === 1
        ? scored[0].score
        : Math.min(
            90,
            Math.round(scored.reduce((acc, c) => acc + c.score, 0) / scored.length),
          );
    const matchType = input.matches.length === 1 ? "single" : "split";
    const attemptId = newId("rec");
    const explanation = {
      algorithm: RECON_ALGORITHM,
      generatedAt: nowIso(),
      origin,
      duplicateAcknowledged: Boolean(duplicate && input.acknowledgeDuplicate),
      reasons:
        input.matches.length === 1
          ? scored[0].reasons
          : [{ code: "split_manual", label: "Human-confirmed split across payments", weight: 50 }],
      matches: input.matches.map((m, index) => ({
        paymentId: m.paymentId,
        amountMinor: m.amountMinor,
        paymentReference: paymentRows[index].reference,
      })),
    };
    await db.prepare(`INSERT INTO reconciliation_attempts
      (id, org_id, statement_transaction_id, status, match_type, total_amount_minor, score,
       origin, explanation_json, notes, created_by, created_at, decided_at)
     VALUES (?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(attemptId,
    actor.orgId,
    txn.id,
    matchType,
    total,
    score,
    origin,
    JSON.stringify(explanation),
    input.notes?.trim() || null,
    actor.userId,
    nowIso(),
    nowIso(),);
    const insertMatch = db.prepare(
      `INSERT INTO reconciliation_matches (id, org_id, attempt_id, payment_id, amount_minor)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const match of input.matches) {
      await insertMatch.run(newId("rcm"), actor.orgId, attemptId, match.paymentId, match.amountMinor);
    }
    await db.prepare("UPDATE statement_transactions SET status = 'matched', matched_at = ? WHERE id = ?").run(nowIso(),
    txn.id,);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "reconciliation.confirmed",
      entityType: "statement_transaction",
      entityId: txn.id,
      summary: `Statement transaction reconciled to ${input.matches.length} payment(s) with score ${score}`,
      metadata: {
        attemptId,
        origin,
        score,
        matchType,
        matches: input.matches,
        statementAmount: txn.amount_minor,
        duplicateAcknowledged: Boolean(duplicate && input.acknowledgeDuplicate),
      },
    });
    await emitEvent(db, actor.orgId, {
      type: "reconciliation.confirmed",
      aggregateType: "reconciliation",
      aggregateId: attemptId,
      dedupeKey: `reconciliation.confirmed:${attemptId}`,
      payload: {
        attemptId,
        statementTransactionId: txn.id,
        payments: input.matches,
        score,
      },
    });
    return { attemptId, score };
  });
}

export async function rejectReconciliation(
  actor: ServiceActor,
  statementTransactionId: string,
  notes: string,
  score = 0,
) {
  requireCapability(actor, "reconciliation:write");
  const clean = notes.trim();
  if (clean.length < 3) throw validation("Explain why the suggested match is rejected");
  return await transaction(async (db) => {
    const txn = await db.prepare("SELECT * FROM statement_transactions WHERE id = ? AND org_id = ?").get(statementTransactionId, actor.orgId) as StatementRow | undefined;
    if (!txn) throw notFound("Statement transaction");
    if (txn.status === "matched") {
      throw new AppError("conflict", 409, "Undo the existing reconciliation before rejecting a suggestion");
    }
    const attemptId = newId("rec");
    await db.prepare(`INSERT INTO reconciliation_attempts
      (id, org_id, statement_transaction_id, status, match_type, total_amount_minor, score,
       origin, explanation_json, notes, created_by, created_at, decided_at)
     VALUES (?, ?, ?, 'rejected', 'single', 0, ?, 'manual', ?, ?, ?, ?, ?)`).run(attemptId,
    actor.orgId,
    txn.id,
    Math.max(0, Math.min(100, score)),
    JSON.stringify({ algorithm: RECON_ALGORITHM, reasons: [], rejected: true }),
    clean,
    actor.userId,
    nowIso(),
    nowIso(),);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "reconciliation.rejected",
      entityType: "statement_transaction",
      entityId: txn.id,
      summary: `Suggested match rejected: ${clean}`,
      metadata: { attemptId },
    });
    return { attemptId };
  });
}

export async function unreconcile(actor: ServiceActor, attemptId: string, reason: string) {
  requireCapability(actor, "reconciliation:write");
  const clean = reason.trim();
  if (clean.length < 3) throw validation("Provide a reason for undoing the reconciliation");
  await transaction(async (db) => {
    const attempt = await db.prepare("SELECT * FROM reconciliation_attempts WHERE id = ? AND org_id = ?").get(attemptId, actor.orgId) as
      | { id: string; status: string; statement_transaction_id: string; total_amount_minor: number }
      | undefined;
    if (!attempt) throw notFound("Reconciliation");
    if (attempt.status !== "confirmed") {
      throw new AppError("invalid_transition", 409, "Only confirmed reconciliations can be undone");
    }
    await db.prepare("UPDATE reconciliation_attempts SET status = 'reversed', reversed_at = ? WHERE id = ?").run(nowIso(), attemptId);
    await db.prepare("UPDATE statement_transactions SET status = 'unmatched', matched_at = NULL WHERE id = ?").run(attempt.statement_transaction_id,);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "reconciliation.reversed",
      entityType: "reconciliation",
      entityId: attemptId,
      summary: `Reconciliation undone: ${clean}`,
      metadata: { statementTransactionId: attempt.statement_transaction_id, amount: attempt.total_amount_minor },
    });
    await emitEvent(db, actor.orgId, {
      type: "reconciliation.reversed",
      aggregateType: "reconciliation",
      aggregateId: attemptId,
      dedupeKey: `reconciliation.reversed:${attemptId}`,
      payload: { attemptId, statementTransactionId: attempt.statement_transaction_id },
    });
  });
}

/**
 * Record a bank statement inflow as a payment and immediately reconcile it.
 * Used when the statement is the only record of a receipt.
 */
export async function recordPaymentFromStatement(
  actor: ServiceActor,
  statementId: string,
) {
  requireCapability(actor, "payments:write");
  return await transaction(async (db) => {
    const txn = await db.prepare("SELECT * FROM statement_transactions WHERE id = ? AND org_id = ?").get(statementId, actor.orgId) as StatementRow | undefined;
    if (!txn) throw notFound("Statement transaction");
    if (txn.status === "matched") throw new AppError("conflict", 409, "Transaction is already reconciled");
    if (txn.amount_minor <= 0) throw validation("Only inflow transactions can be recorded as payments");
    const externalId = `stx:${txn.fingerprint}`;
    const payment = await recordPayment(
      actor,
      {
        amountMinor: txn.amount_minor,
        method: "bank_transfer",
        receivedAt: txn.txn_date,
        reference: txn.external_ref ?? `Import row ${txn.row_number}`,
        notes: `Recorded from statement transaction: ${txn.description}`,
      },
      {
        source: "bank_statement",
        provider: "bank_statement",
        externalId,
        duplicateBehavior: "return",
      },
    );
    if (payment.duplicate) {
      throw new AppError("conflict", 409, "A payment for this statement transaction already exists");
    }
    const result = await confirmReconciliation(actor, {
      statementTransactionId: txn.id,
      matches: [{ paymentId: payment.paymentId, amountMinor: txn.amount_minor }],
      notes: "Recorded from the bank statement and reconciled immediately",
      acknowledgeDuplicate: false,
    });
    return { paymentId: payment.paymentId, attemptId: result.attemptId };
  });
}

export async function autoReconcile(actor: ServiceActor) {
  requireCapability(actor, "reconciliation:write");
  const settings = parseSettings((await getOrganization(actor)).settings_json);
  if (!settings.autoReconcileEnabled) {
    throw new AppError(
      "conflict",
      409,
      "Automatic reconciliation is disabled for this organization. Enable it in Settings first.",
    );
  }
  const db = getDb();
  const rows = await db.prepare(`SELECT id FROM statement_transactions
   WHERE org_id = ? AND status = 'unmatched' AND amount_minor > 0
   ORDER BY txn_date ASC LIMIT 100`).all(actor.orgId) as Array<{ id: string }>;
  let matched = 0;
  let skipped = 0;
  for (const row of rows) {
    try {
      const candidates = await getCandidates(actor, row.id);
      const best = candidates.candidates[0];
      if (!best || !candidates.autoEligibleCandidateId) {
        skipped += 1;
        continue;
      }
      const second = candidates.candidates[1];
      if (second && best.score - second.score < 10) {
        skipped += 1;
        continue;
      }
      await confirmReconciliationWithOrigin(actor, {
        statementTransactionId: row.id,
        matches: [{ paymentId: best.paymentId, amountMinor: candidates.transaction.amount_minor }],
        notes: "Automatically matched under the organization auto-reconciliation policy",
        acknowledgeDuplicate: false,
      }, "auto");
      matched += 1;
    } catch {
      skipped += 1;
    }
  }
  await transaction(async (tx) => await recordAudit(tx, actor.orgId, { userId: actor.userId, label: actor.userName }, {
    action: "reconciliation.auto_run",
    entityType: "organization",
    entityId: actor.orgId,
    summary: `Auto-reconciliation run: ${matched} matched, ${skipped} skipped`,
    metadata: { attempted: rows.length, matched, skipped },
  }));
  return { attempted: rows.length, matched, skipped };
}

export async function listStatementTransactions(
  actor: ServiceActor,
  query: {
    status?: string;
    q?: string;
    from?: string;
    to?: string;
    importId?: string;
    page: number;
    pageSize: number;
  },
) {
  const db = getDb();
  const conditions = ["st.org_id = ?"];
  const params: unknown[] = [actor.orgId];
  if (query.status) {
    conditions.push("st.status = ?");
    params.push(query.status);
  }
  if (query.q) {
    conditions.push(
      "(st.description LIKE ? ESCAPE '\\' OR st.external_ref LIKE ? ESCAPE '\\' OR st.counterparty LIKE ? ESCAPE '\\')",
    );
    const pattern = `%${escapeLike(query.q)}%`;
    params.push(pattern, pattern, pattern);
  }
  if (query.from) {
    conditions.push("st.txn_date >= ?");
    params.push(query.from);
  }
  if (query.to) {
    conditions.push("st.txn_date <= ?");
    params.push(query.to);
  }
  if (query.importId) {
    conditions.push("st.import_id = ?");
    params.push(query.importId);
  }
  const where = conditions.join(" AND ");
  const total = (
    await db.prepare(`SELECT COUNT(*) AS c FROM statement_transactions st WHERE ${where}`).get(...params) as { c: number }
  ).c;
  const rows = await db.prepare(`SELECT st.*, i.filename AS import_filename FROM statement_transactions st
   JOIN statement_imports i ON i.id = st.import_id
   WHERE ${where}
   ORDER BY (st.status = 'unmatched') DESC, st.txn_date DESC, st.row_number
   LIMIT ? OFFSET ?`).all(...params, query.pageSize, (query.page - 1) * query.pageSize) as StatementRow[];
  const withHints: Array<StatementRow & { candidate_hint: number }> = [];
  for (const row of rows) {
    const hint = await db.prepare(`SELECT COUNT(*) AS c FROM payments p
     WHERE p.org_id = ? AND p.currency = ? AND p.status <> 'reversed'
       AND abs(p.amount_minor - abs(?::bigint)) <= GREATEST(1::bigint, abs(?::bigint) / 100)
       AND abs((substr(p.received_at, 1, 10)::date - ?::date)) <= 7`).get(actor.orgId, row.currency, row.amount_minor, row.amount_minor, row.txn_date) as { c: number };
    withHints.push({ ...row, candidate_hint: hint.c });
  }
  return { rows: withHints, total };
}

export async function reconciliationSummary(actor: ServiceActor) {
  const db = getDb();
  const counts = await db.prepare(`SELECT status, COUNT(*) AS c, COALESCE(SUM(amount_minor), 0) AS total
   FROM statement_transactions WHERE org_id = ? GROUP BY status`).all(actor.orgId) as Array<{ status: string; c: number; total: number }>;
  const map = Object.fromEntries(counts.map((r) => [r.status, r]));
  const windowEnd = todayIso();
  const windowStart = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const inWindow = await db.prepare(`SELECT COUNT(*) AS total,
    SUM(CASE WHEN status = 'matched' THEN 1 ELSE 0 END) AS matched
   FROM statement_transactions WHERE org_id = ? AND txn_date BETWEEN ? AND ?`).get(actor.orgId, windowStart, windowEnd) as { total: number; matched: number };
  const duplicates = await db.prepare("SELECT COUNT(*) AS c FROM import_rows WHERE org_id = ? AND status = 'duplicate'").get(actor.orgId) as { c: number };
  return {
    matchedCount: map.matched?.c ?? 0,
    unmatchedCount: map.unmatched?.c ?? 0,
    excludedCount: map.excluded?.c ?? 0,
    unmatchedValue: map.unmatched?.total ?? 0,
    matchedValue: map.matched?.total ?? 0,
    duplicateCount: duplicates.c,
    windowStart,
    windowEnd,
    matchRate: inWindow.total > 0 ? Math.round((inWindow.matched / inWindow.total) * 100) : 0,
  };
}

export function statementFingerprint(parts: {
  date: string;
  amountMinor: number;
  reference: string | null;
  description: string;
}): string {
  return sha256Hex(
    [
      parts.date,
      String(parts.amountMinor),
      (parts.reference ?? "").toLowerCase().trim(),
      parts.description.toLowerCase().replace(/\s+/g, " ").trim(),
    ].join("|"),
  );
}
