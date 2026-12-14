import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db";
import { verifyAuditChain } from "@/server/audit";
import { recordPayment } from "@/server/payments";
import { bootstrap, createTestInvoice, type Bootstrap } from "./helpers";

let ctx: Bootstrap;

beforeEach(async () => {
  ctx = await bootstrap("owner");
});
afterEach(async () => {
  await ctx.db.exec(`CREATE OR REPLACE TRIGGER trg_audit_update_guard BEFORE UPDATE ON audit_events FOR EACH ROW EXECUTE FUNCTION fn_audit_immutable()`);
});
afterAll(async () => await closeDb());

describe("audit trail", () => {
  it("chains every event and verifies the chain", async () => {
    await createTestInvoice(ctx.actor, { amount: 1000 });
    await recordPayment(ctx.actor, { amountMinor: 500, method: "cash", reference: "AU-1" });
    const result = await verifyAuditChain(ctx.db, ctx.organization.id);
    expect(result.ok).toBe(true);
    expect(result.checked).toBeGreaterThanOrEqual(4);
  });

  it("rejects updates and deletes of audit events", async () => {
    await createTestInvoice(ctx.actor, { amount: 1000 });
    const event = await ctx.db
      .prepare("SELECT id FROM audit_events WHERE org_id = ? LIMIT 1")
      .get(ctx.organization.id) as { id: string };
    await expect(
      ctx.db.prepare("UPDATE audit_events SET summary = 'tampered' WHERE id = ?").run(event.id),
    ).rejects.toThrow(/audit_immutable/i);
    await expect(ctx.db.prepare("DELETE FROM audit_events WHERE id = ?").run(event.id)).rejects.toThrow(
      /audit_immutable/i,
    );
  });

  it("detects a tampered chain when the guard is bypassed", async () => {
    await createTestInvoice(ctx.actor, { amount: 1000 });
    await recordPayment(ctx.actor, { amountMinor: 100, method: "cash", reference: "AU-2" });
    expect((await verifyAuditChain(ctx.db, ctx.organization.id)).ok).toBe(true);

    // Simulate privileged tampering that bypasses the guard; verification must
    // still detect the broken chain.
    await ctx.db.exec("DROP TRIGGER trg_audit_update_guard ON audit_events");
    await ctx.db
      .prepare("UPDATE audit_events SET summary = 'rewritten history' WHERE org_id = ? AND seq = (SELECT MIN(seq) FROM audit_events WHERE org_id = ?)")
      .run(ctx.organization.id, ctx.organization.id);
    const result = await verifyAuditChain(ctx.db, ctx.organization.id);
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it("detects tampered metadata, not just summaries", async () => {
    await recordPayment(ctx.actor, { amountMinor: 100, method: "cash", reference: "AU-META" });
    await ctx.db.exec("DROP TRIGGER trg_audit_update_guard ON audit_events");
    await ctx.db
      .prepare("UPDATE audit_events SET metadata_json = '{\"method\":\"wire\"}' WHERE action = 'payment.recorded'")
      .run();
    const result = await verifyAuditChain(ctx.db, ctx.organization.id);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("hash mismatch");
  });

  it("attributes events to the acting user and stores metadata", async () => {
    await recordPayment(ctx.actor, { amountMinor: 2500, method: "cash", reference: "META-1" });
    const event = await ctx.db
      .prepare("SELECT actor_label, action, metadata_json FROM audit_events WHERE action = 'payment.recorded'")
      .get() as { actor_label: string; action: string; metadata_json: string };
    expect(event.actor_label).toBe(ctx.user.name);
    expect(JSON.parse(event.metadata_json)).toMatchObject({ method: "cash" });
  });
});

