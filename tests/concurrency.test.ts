import { spawn } from "node:child_process";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db";
import { recordPayment } from "@/server/payments";
import { bootstrap, createTestCustomer, createTestInvoice, type Bootstrap } from "./helpers";

let ctx: Bootstrap;

beforeEach(async () => {
  ctx = await bootstrap("owner");
});
afterAll(async () => await closeDb());

function runWorker(env: NodeJS.ProcessEnv): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const tsxCli = path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
    const child = spawn(process.execPath, [tsxCli, "scripts/concurrent-allocate.ts"], {
      cwd: process.cwd(),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += String(chunk);
    });
    child.on("close", (code) => resolve({ code, output }));
  });
}

describe("concurrent financial writes", () => {
  it("allows exactly one of two competing allocations to commit", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 100_000 });
    const payment = await recordPayment(ctx.actor, {
      customerId: customer.id,
      amountMinor: 100_000,
      method: "bank_transfer",
      reference: "CONCURRENT-1",
    });
    const databaseUrl = process.env.DATABASE_URL!;
    const startAt = String(Date.now() + 1_500);
    const env = {
      ...process.env,
      DATABASE_URL: databaseUrl,
      LEDGER_AUDIT_KEY: process.env.LEDGER_AUDIT_KEY,
      ORG_ID: ctx.organization.id,
      ACTOR_ID: ctx.user.id,
      ACTOR_NAME: ctx.user.name,
      PAYMENT_ID: payment.paymentId,
      INVOICE_ID: invoice.id,
      START_AT: startAt,
    };
    const [a, b] = await Promise.all([runWorker(env), runWorker(env)]);
    const results = [a, b]
      .map((r) => {
        const line = r.output.split(/\r?\n/).find((l) => l.trim().startsWith("{"));
        try {
          return line ? (JSON.parse(line) as { ok: boolean; error?: string }) : { ok: false, error: r.output };
        } catch {
          return { ok: false, error: r.output };
        }
      })
      .filter(Boolean);
    expect(results.filter((r) => r.ok)).toHaveLength(1);

    const db = getDb();
    const allocations = await db
      .prepare("SELECT amount_minor FROM allocations WHERE payment_id = ?")
      .all<{ amount_minor: number }>(payment.paymentId);
    expect(allocations).toHaveLength(1);
    expect(allocations[0].amount_minor).toBe(70_000);
    const balance = await db
      .prepare("SELECT unallocated_minor FROM v_payment_balances WHERE id = ?")
      .get<{ unallocated_minor: number }>(payment.paymentId);
    expect(balance!.unallocated_minor).toBe(30_000);
    const journals = await db
      .prepare("SELECT COUNT(*) AS c FROM journal_entries WHERE source_type = 'allocation' AND source_id IN (SELECT id FROM allocations WHERE payment_id = ?)")
      .get<{ c: number }>(payment.paymentId);
    expect(journals!.c).toBe(1);
  }, 30_000);
});

