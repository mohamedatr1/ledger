import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db";
import { adjustInvoice, cancelInvoice, getInvoice, listInvoices, reverseInvoiceAdjustment } from "@/server/invoices";
import { bootstrap, createTestCustomer, createTestInvoice, type Bootstrap } from "./helpers";

let ctx: Bootstrap;

beforeEach(async () => {
  ctx = await bootstrap("owner");
});
afterAll(async () => await closeDb());

async function outstanding(invoiceId: string): Promise<number> {
  return (
    await ctx.db.prepare("SELECT outstanding_minor FROM v_invoice_balances WHERE id = ?").get(invoiceId) as {
      outstanding_minor: number;
    }
  ).outstanding_minor;
}

describe("invoice adjustments and cancellation", () => {
  it("posts and reverses a credit adjustment without editing history", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 100_000 });
    const adjustment = await adjustInvoice(ctx.actor, invoice.id, 25_000, "Agreed service credit");
    expect(await outstanding(invoice.id)).toBe(75_000);

    const detail = await getInvoice(ctx.actor, invoice.id);
    expect(detail.adjustments).toHaveLength(1);

    await reverseInvoiceAdjustment(ctx.actor, adjustment.adjustmentId, "Credit applied to the wrong invoice");
    expect(await outstanding(invoice.id)).toBe(100_000);
    const reversed = await ctx.db
      .prepare("SELECT reversed_at, reversal_journal_id FROM invoice_adjustments WHERE id = ?")
      .get(adjustment.adjustmentId) as { reversed_at: string; reversal_journal_id: string };
    expect(reversed.reversed_at).toBeTruthy();
    expect(reversed.reversal_journal_id).toBeTruthy();
    await expect(reverseInvoiceAdjustment(ctx.actor, adjustment.adjustmentId, "Again")).rejects.toThrow(/already reversed/i);

    await cancelInvoice(ctx.actor, invoice.id, "Customer cancelled before payment");
    expect((await getInvoice(ctx.actor, invoice.id)).invoice.status).toBe("cancelled");
  });

  it("blocks an adjustment above the outstanding balance and edits to posted adjustments", async () => {
    const invoice = await createTestInvoice(ctx.actor, { amount: 10_000 });
    await expect(adjustInvoice(ctx.actor, invoice.id, 10_001, "Too much")).rejects.toThrow(/exceeds outstanding/i);
    const adjustment = await adjustInvoice(ctx.actor, invoice.id, 2000, "Small credit");
    await expect(
      ctx.db.prepare("UPDATE invoice_adjustments SET amount_minor = 1 WHERE id = ?").run(adjustment.adjustmentId),
    ).rejects.toThrow(/adjustment_immutable/i);
    await expect(
      ctx.db.prepare("DELETE FROM invoice_adjustments WHERE id = ?").run(adjustment.adjustmentId),
    ).rejects.toThrow(/adjustment_immutable/i);
  });

  it("distinguishes a fully credited invoice from a cash-paid invoice", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const credited = await createTestInvoice(ctx.actor, { customer, amount: 10_000 });
    await adjustInvoice(ctx.actor, credited.id, 10_000, "Full credit");
    const list = await listInvoices(ctx.actor, { page: 1, pageSize: 25, customerId: customer.id });
    expect(list.rows[0].display_status).toBe("credited");
    expect(list.rows[0].paid_minor).toBe(0);
    expect(list.rows[0].outstanding_minor).toBe(0);
  });
});
