/**
 * Child process used by tests/concurrency.test.ts.
 * Attempts one allocation after a shared start time. Exits 0 with a JSON line.
 */
import { allocatePayment } from "@/server/payments";
import type { ServiceActor } from "@/lib/actor";

async function main() {
  const startAt = Number(process.env.START_AT ?? 0);
  const wait = Math.max(0, startAt - Date.now());
  if (wait > 0) {
    const shared = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(shared, 0, 0, wait);
  }

  const actor: ServiceActor = {
    userId: process.env.ACTOR_ID!,
    userName: process.env.ACTOR_NAME ?? "Concurrent Worker",
    orgId: process.env.ORG_ID!,
    role: "owner",
  };

  try {
    const result = await allocatePayment(actor, {
      paymentId: process.env.PAYMENT_ID!,
      invoiceId: process.env.INVOICE_ID!,
      amountMinor: 70_000,
    });
    console.log(JSON.stringify({ ok: true, ...result }));
    process.exit(0);
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    process.exit(0);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
