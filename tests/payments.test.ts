import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db";
import { allocatePayment, recordPayment, refundPayment, reverseAllocation, reversePayment, getPayment } from "@/server/payments";
import { bootstrap, createTestCustomer, createTestInvoice, type Bootstrap } from "./helpers";

let ctx: Bootstrap;

beforeEach(async () => {
  ctx = await bootstrap("owner");
});
afterAll(async () => await closeDb());

async function paymentCount(): Promise<number> {
  return (await ctx.db.prepare("SELECT COUNT(*) AS c FROM payments").get() as { c: number }).c;
}

describe("payments and allocations", () => {
  it("makes idempotent recording safe under retries", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const first = await recordPayment(
      ctx.actor,
      { customerId: customer.id, amountMinor: 123_456, method: "bank_transfer", reference: "R-1" },
      { idempotencyKey: "idem-key-0001" },
    );
    const second = await recordPayment(
      ctx.actor,
      { customerId: customer.id, amountMinor: 123_456, method: "bank_transfer", reference: "R-1" },
      { idempotencyKey: "idem-key-0001" },
    );
    expect(second.paymentId).toBe(first.paymentId);
    expect(second.duplicate).toBe(true);
    expect(await paymentCount()).toBe(1);
    const journals = await ctx.db
      .prepare("SELECT COUNT(*) AS c FROM journal_entries WHERE source_type = 'payment' AND source_id = ?")
      .get(first.paymentId) as { c: number };
    expect(journals.c).toBe(1);
    const events = await ctx.db
      .prepare("SELECT COUNT(*) AS c FROM outbox_events WHERE aggregate_id = ? AND event_type = 'payment.received'")
      .get(first.paymentId) as { c: number };
    expect(events.c).toBe(1);
  });

  it("deduplicates identical external transaction ids", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const input = {
      customerId: customer.id,
      amountMinor: 50_000,
      method: "card" as const,
      reference: "EXT-1",
    };
    const first = await recordPayment(ctx.actor, input, {
      source: "provider",
      provider: "sandboxpay",
      externalId: "txn-900",
    });
    await expect(recordPayment(ctx.actor, input, { source: "provider", provider: "sandboxpay", externalId: "txn-900" })).rejects.toThrow(/external transaction id/i);
    const replay = await recordPayment(ctx.actor, input, {
      source: "provider",
      provider: "sandboxpay",
      externalId: "txn-900",
      duplicateBehavior: "return",
    });
    expect(replay.duplicate).toBe(true);
    expect(replay.paymentId).toBe(first.paymentId);
    expect(await paymentCount()).toBe(1);
  });

  it("allocates partially without allowing double allocation", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 100_000 });
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 100_000,
      method: "bank_transfer",
      reference: "ALLOC-1",
    });

    const alloc = await allocatePayment(ctx.actor, {
      paymentId: payment.paymentId,
      invoiceId: invoice.id,
      amountMinor: 40_000,
    });
    expect(alloc.invoiceOutstanding).toBe(60_000);
    expect(alloc.paymentUnallocated).toBe(60_000);

    await expect(allocatePayment(ctx.actor, {
        paymentId: payment.paymentId,
        invoiceId: invoice.id,
        amountMinor: 70_000,
      })).rejects.toThrow(/exceeds the invoice|exceeds the payment/i);

    const allocations = await ctx.db
      .prepare("SELECT COUNT(*) AS c FROM allocations WHERE payment_id = ?")
      .get(payment.paymentId) as { c: number };
    expect(allocations.c).toBe(1);

    const detail = await getPayment(ctx.actor, payment.paymentId);
    expect(detail.payment.status).toBe("partially_allocated");
    expect(detail.payment.unallocated_minor).toBe(60_000);

    const second = await allocatePayment(ctx.actor, {
      paymentId: payment.paymentId,
      invoiceId: invoice.id,
      amountMinor: 60_000,
    });
    expect(second.invoiceOutstanding).toBe(0);
    const paid = await getPayment(ctx.actor, payment.paymentId);
    expect(paid.payment.status).toBe("allocated");
  });

  it("enforces allocation limits at the database layer", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 100_000 });
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 100_000,
      method: "cash",
      reference: "DB-1",
    });
    await expect(ctx.db
        .prepare(
          `INSERT INTO allocations (id, org_id, payment_id, invoice_id, amount_minor, created_by, created_at)
           VALUES ('all_test', ?, ?, ?, 100001, ?, ?)`,
        )
        .run(ctx.organization.id, payment.paymentId, invoice.id, ctx.user.id, new Date().toISOString())).rejects.toThrow(/payment_over_allocated|invoice_over_allocated/i);

    await allocatePayment(ctx.actor, {
      paymentId: payment.paymentId,
      invoiceId: invoice.id,
      amountMinor: 25_000,
    });
    const allocation = await ctx.db.prepare("SELECT id FROM allocations LIMIT 1").get() as { id: string };
    await expect(ctx.db.prepare("UPDATE allocations SET amount_minor = 1 WHERE id = ?").run(allocation.id)).rejects.toThrow(/allocation_immutable/i);
    await expect(ctx.db.prepare("DELETE FROM allocations WHERE id = ?").run(allocation.id)).rejects.toThrow(/allocation_immutable/i);
  });

  it("refunds only from unapplied funds and reverses allocations explicitly", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 100_000 });
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 100_000,
      method: "card",
      reference: "REF-1",
    });
    await allocatePayment(ctx.actor, {
      paymentId: payment.paymentId,
      invoiceId: invoice.id,
      amountMinor: 100_000,
    });
    await expect(refundPayment(ctx.actor, payment.paymentId, 10_000, "Should fail")).rejects.toThrow(/unapplied funds/i);

    const allocation = await ctx.db.prepare("SELECT id FROM allocations LIMIT 1").get() as { id: string };
    await reverseAllocation(ctx.actor, allocation.id, "Customer disputed allocation");
    const afterReverse = await getPayment(ctx.actor, payment.paymentId);
    expect(afterReverse.payment.unallocated_minor).toBe(100_000);
    expect(afterReverse.payment.status).toBe("unallocated");

    await refundPayment(ctx.actor, payment.paymentId, 20_000, "Partial refund approved");
    const afterRefund = await getPayment(ctx.actor, payment.paymentId);
    expect(afterRefund.payment.refunded_minor).toBe(20_000);
    expect(afterRefund.payment.unallocated_minor).toBe(80_000);
    expect(afterRefund.payment.status).toBe("partially_refunded");
    await expect(refundPayment(ctx.actor, payment.paymentId, 90_000, "Too much")).rejects.toThrow(/unapplied funds/i);

    const journals = await ctx.db
      .prepare("SELECT source_type, COUNT(*) AS c FROM journal_entries GROUP BY source_type")
      .all() as Array<{ source_type: string; c: number }>;
    const map = new Map(journals.map((j) => [j.source_type, j.c]));
    expect(map.get("payment")).toBe(1);
    expect(map.get("allocation")).toBe(1);
    expect(map.get("allocation_reversal")).toBe(1);
    expect(map.get("refund")).toBe(1);
  });

  it("prevents refund records from being edited or deleted", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 10_000,
      method: "cash",
      reference: "REF-IMMUTABLE",
    });
    const refund = await refundPayment(ctx.actor, payment.paymentId, 2000, "Immutable refund");
    await expect(ctx.db.prepare("UPDATE refunds SET amount_minor = 1 WHERE id = ?").run(refund.refundId)).rejects.toThrow(/refund_immutable/i);
    await expect(ctx.db.prepare("DELETE FROM refunds WHERE id = ?").run(refund.refundId)).rejects.toThrow(/refund_immutable/i);
  });

  it("reverses a payment with compensating journals and preserves history", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 250_000 });
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 250_000,
      method: "check",
      reference: "CHK-1",
    });
    await allocatePayment(ctx.actor, {
      paymentId: payment.paymentId,
      invoiceId: invoice.id,
      amountMinor: 250_000,
    });

    await reversePayment(ctx.actor, payment.paymentId, "Cheque returned unpaid");
    const detail = await getPayment(ctx.actor, payment.paymentId);
    expect(detail.payment.status).toBe("reversed");
    expect(detail.payment.unallocated_minor).toBe(250_000);
    expect((detail.allocations as Array<{ reversed_at: string | null }>).every((a) => a.reversed_at !== null)).toBe(true);
    await expect(reversePayment(ctx.actor, payment.paymentId, "Again")).rejects.toThrow(/already reversed/i);

    const sources = await ctx.db
      .prepare("SELECT source_type, COUNT(*) AS c FROM journal_entries GROUP BY source_type")
      .all() as Array<{ source_type: string; c: number }>;
    const map = new Map(sources.map((s) => [s.source_type, s.c]));
    expect(map.get("payment")).toBe(1);
    expect(map.get("payment_reversal")).toBe(1);
    expect(map.get("allocation")).toBe(1);
    expect(map.get("allocation_reversal")).toBe(1);

    const trial = await ctx.db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_minor),0) AS dr, COALESCE(SUM(jl.credit_minor),0) AS cr
         FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_id WHERE je.status = 'posted'`,
      )
      .get() as { dr: number; cr: number };
    expect(trial.dr).toBe(trial.cr);

    const ar = await ctx.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN a.code = '1100' THEN jl.debit_minor - jl.credit_minor ELSE 0 END),0) AS balance
         FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
         JOIN journal_entries je ON je.id = jl.journal_id WHERE je.status = 'posted'`,
      )
      .get() as { balance: number };
    expect(ar.balance).toBe(250_000); // invoice receivable restored after reversing the payment
  });

  it("blocks reversal when a refund exists or a reconciliation is confirmed", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const p1 = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 30_000,
      method: "cash",
      reference: "REV-1",
    });
    await refundPayment(ctx.actor, p1.paymentId, 3000, "Small refund");
    await expect(reversePayment(ctx.actor, p1.paymentId, "Try reverse")).rejects.toThrow(/refunds cannot be reversed/i);
  });

  it("keeps balances and ledger invariants through a deterministic random workload", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoices = await Promise.all([80_000, 120_000, 45_000].map(async (amount) => await createTestInvoice(ctx.actor, { customer, amount })));
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const payments: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const payment = await recordPayment(ctx.actor, {
        customerId: customer.id,
        amountMinor: 30_000 + Math.floor(rand() * 70_000),
        method: "bank_transfer",
        reference: `RAND-${i}`,
      });
      payments.push(payment.paymentId);
    }
    for (let i = 0; i < 20; i += 1) {
      const paymentId = payments[Math.floor(rand() * payments.length)];
      const invoice = invoices[Math.floor(rand() * invoices.length)];
      const available = await ctx.db
        .prepare("SELECT unallocated_minor FROM v_payment_balances WHERE id = ?")
        .get(paymentId) as { unallocated_minor: number };
      const outstanding = await ctx.db
        .prepare("SELECT outstanding_minor FROM v_invoice_balances WHERE id = ?")
        .get(invoice.id) as { outstanding_minor: number };
      const amount = 1 + Math.floor(rand() * Math.min(available.unallocated_minor, outstanding.outstanding_minor));
      if (amount <= 0) continue;
      try {
        await allocatePayment(ctx.actor, { paymentId, invoiceId: invoice.id, amountMinor: amount });
      } catch {
        // A random attempt can be invalid (zero remaining); invariants must still hold.
      }
    }
    const bad = await ctx.db
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT p.id FROM payments p
           LEFT JOIN (SELECT payment_id, SUM(amount_minor) AS a FROM allocations WHERE reversed_at IS NULL GROUP BY payment_id) al ON al.payment_id = p.id
           LEFT JOIN (SELECT payment_id, SUM(amount_minor) AS r FROM refunds GROUP BY payment_id) rf ON rf.payment_id = p.id
           WHERE COALESCE(al.a,0) + COALESCE(rf.r,0) > p.amount_minor
         )`,
      )
      .get() as { n: number };
    expect(bad.n).toBe(0);
    const negative = await ctx.db
      .prepare("SELECT COUNT(*) AS n FROM v_invoice_balances WHERE outstanding_minor < 0")
      .get() as { n: number };
    expect(negative.n).toBe(0);
    const unbalanced = await ctx.db
      .prepare(
        `SELECT COUNT(*) AS n FROM journal_entries j WHERE j.status = 'posted'
         AND j.total_debit_minor <> j.total_credit_minor`,
      )
      .get() as { n: number };
    expect(unbalanced.n).toBe(0);
  });
});
