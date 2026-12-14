import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db";
import { createOrganization } from "@/server/orgs";
import { createCustomer, getCustomer, listCustomers } from "@/server/customers";
import { createInvoice, getInvoice, listInvoices } from "@/server/invoices";
import { recordPayment, getPayment, listPayments } from "@/server/payments";
import { dashboard } from "@/server/reports";
import { createException, listExceptions } from "@/server/exceptions";
import { bootstrap, createTestCustomer, createTestInvoice, createTestUser, type Bootstrap } from "./helpers";
import type { ServiceActor } from "@/lib/actor";

let ctx: Bootstrap;
let otherActor: ServiceActor;
let otherOrgId: string;

beforeEach(async () => {
  ctx = await bootstrap("owner");
  const otherUser = await createTestUser(ctx.db, "Other Tenant");
  const otherOrg = await createOrganization(
    { name: "Other Tenant Org", baseCurrency: "USD" },
    otherUser.id,
    otherUser.name,
  );
  otherOrgId = otherOrg.id;
  otherActor = { userId: otherUser.id, userName: otherUser.name, orgId: otherOrg.id, role: "owner" };
});
afterAll(async () => await closeDb());

describe("tenant isolation", () => {
  it("returns not-found rather than cross-tenant records", async () => {
    const customer = await createTestCustomer(ctx.actor, "Private Customer");
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 99_000 });
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 99_000,
      method: "cash",
      reference: "PRIVATE-1",
    });

    await expect(getCustomer(otherActor, customer.id)).rejects.toThrow(/not found/i);
    await expect(getInvoice(otherActor, invoice.id)).rejects.toThrow(/not found/i);
    await expect(getPayment(otherActor, payment.paymentId)).rejects.toThrow(/not found/i);

    expect((await listCustomers(otherActor, { page: 1, pageSize: 25 })).total).toBe(0);
    expect((await listInvoices(otherActor, { page: 1, pageSize: 25 })).total).toBe(0);
    expect((await listPayments(otherActor, { page: 1, pageSize: 25 })).total).toBe(0);
    expect((await listExceptions(otherActor, { page: 1, pageSize: 25 })).total).toBe(0);
  });

  it("keeps dashboard aggregates separated", async () => {
    await createTestInvoice(ctx.actor, { amount: 500_000 });
    await recordPayment(ctx.actor, { amountMinor: 100_000, method: "cash", reference: "A-ONLY" });
    const dashboardA = await dashboard(ctx.actor);
    const dashboardB = await dashboard(otherActor);
    expect(dashboardA.metrics.outstandingMinor).toBe(500_000);
    expect(dashboardA.metrics.collectedMinor).toBe(100_000);
    expect(dashboardB.metrics.outstandingMinor).toBe(0);
    expect(dashboardB.metrics.collectedMinor).toBe(0);
  });

  it("blocks cross-tenant customer/invoice relationships at the database level", async () => {
    const foreignCustomer = await createTestCustomer(ctx.actor);
    const now = new Date().toISOString();
    await expect(
      ctx.db
        .prepare(
          `INSERT INTO invoices
            (id, org_id, customer_id, number, issue_date, due_date, currency, subtotal_minor,
             tax_minor, total_minor, status, created_by, created_at, updated_at)
           VALUES ('inv_cross', ?, ?, 'X-1', '2026-01-01', '2026-02-01', 'USD', 1, 0, 1, 'draft', ?, ?, ?)`,
        )
        .run(otherOrgId, foreignCustomer.id, ctx.user.id, now, now),
    ).rejects.toThrow(/tenant_mismatch/i);
  });

  it("rejects unsupported functional currencies and accepts DZD at the service layer", async () => {
    await expect(
      createOrganization(
        { name: "Unsupported Currency Org", baseCurrency: "XXX" },
        ctx.user.id,
        ctx.user.name,
      ),
    ).rejects.toThrow(/unsupported/i);

    const dzd = await createOrganization(
      { name: "Algiers Demo Org", baseCurrency: "dzd" },
      ctx.user.id,
      ctx.user.name,
    );
    expect(dzd.base_currency).toBe("DZD");
  });

  it("does not allow a user to create records in an organization they do not belong to", async () => {
    const created = await createCustomer(ctx.actor, { name: "Only In A" });
    expect(created.org_id).toBe(ctx.organization.id);
    expect(created.org_id).not.toBe(otherOrgId);
    const exceptionId = await createException(otherActor, {
      type: "suspicious_activity",
      severity: "low",
      title: "Other org test",
      description: "Base exception for isolation test",
    });
    expect(await ctx.db.prepare("SELECT org_id FROM exceptions WHERE id = ?").get(exceptionId)).toEqual({
      org_id: otherOrgId,
    });
  });
});
