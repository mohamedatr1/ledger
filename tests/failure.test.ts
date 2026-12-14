import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, transaction } from "@/db";
import { allocatePayment, recordPayment, getPayment } from "@/server/payments";
import { confirmImport, uploadStatementImport, getImport } from "@/server/imports";
import { bootstrap, createTestCustomer, createTestInvoice, type Bootstrap } from "./helpers";

let ctx: Bootstrap;

beforeEach(async () => {
  ctx = await bootstrap("owner");
});
afterAll(async () => await closeDb());

async function counts() {
  const q = async (sql: string) => (await ctx.db.prepare(sql).get() as { c: number }).c;
  return {
    payments: q("SELECT COUNT(*) AS c FROM payments"),
    allocations: q("SELECT COUNT(*) AS c FROM allocations"),
    journals: q("SELECT COUNT(*) AS c FROM journal_entries"),
    audit: q("SELECT COUNT(*) AS c FROM audit_events"),
    outbox: q("SELECT COUNT(*) AS c FROM outbox_events"),
  };
}

describe("failure atomicity", () => {
  it("leaves no partial state when an allocation violates a limit", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 10_000 });
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 10_000,
      method: "cash",
      reference: "ATOM-1",
    });
    const before = await counts();
    await expect(
      allocatePayment(ctx.actor, {
        paymentId: payment.paymentId,
        invoiceId: invoice.id,
        amountMinor: 20_000,
      }),
    ).rejects.toThrow();
    const after = await counts();
    expect(after).toEqual(before);
    expect((await getPayment(ctx.actor, payment.paymentId)).payment.unallocated_minor).toBe(10_000);
  });

  it("does not import or leave an import half-confirmed when validation fails", async () => {
    const text = [
      "Date,Description,Amount,Reference,Counterparty",
      "2026-03-01,Valid,10.00,REF-1,Customer A",
      "invalid-date,Broken,20.00,REF-2,Customer B",
    ].join("\n");
    const uploaded = await uploadStatementImport(ctx.actor, {
      filename: "partial.csv",
      size: Buffer.byteLength(text),
      buffer: Buffer.from(text),
    });
    const before = await counts();
    await expect(confirmImport(ctx.actor, uploaded.importId, {})).rejects.toThrow(/failed validation/i);
    expect(await counts()).toEqual(before);
    expect((await getImport(ctx.actor, uploaded.importId)).import.status).toBe("preview_ready");
    expect(
      (await ctx.db.prepare("SELECT COUNT(*) AS c FROM statement_transactions").get() as { c: number }).c,
    ).toBe(0);
  });

  it("does not create a payment when the customer is invalid", async () => {
    const before = await counts();
    await expect(
      recordPayment(ctx.actor, {
        customerId: "cus_missing",
        amountMinor: 100,
        method: "cash",
        reference: "MISSING",
      }),
    ).rejects.toThrow(/not found/i);
    expect(await counts()).toEqual(before);
  });

  it("keeps the payment and its journals consistent after a rollback", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 5000 });
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 5000,
      method: "cash",
      reference: "ROLL-1",
    });
    const before = await counts();
    await expect(
      transaction(async () => {
        await allocatePayment(ctx.actor, {
          paymentId: payment.paymentId,
          invoiceId: invoice.id,
          amountMinor: 5000,
        });
        throw new Error("Simulated crash after allocation");
      }),
    ).rejects.toThrow(/Simulated crash/);
    expect(await counts()).toEqual(before);
    expect((await getPayment(ctx.actor, payment.paymentId)).payment.unallocated_minor).toBe(5000);
    const invoiceBalance = await ctx.db
      .prepare("SELECT outstanding_minor FROM v_invoice_balances WHERE id = ?")
      .get(invoice.id) as { outstanding_minor: number };
    expect(invoiceBalance.outstanding_minor).toBe(5000);
  });
});
