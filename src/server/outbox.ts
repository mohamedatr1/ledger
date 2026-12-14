import { getDb, transaction, type Db } from "@/db";
import { newId } from "@/lib/ids";

export interface OutboxEvent {
  id: string;
  org_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  dedupe_key: string;
  payload_json: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  available_at: string;
  created_at: string;
  delivered_at: string | null;
  last_error: string | null;
}

/** Enqueue an event inside the caller's transaction (transactional outbox). */
export async function emitEvent(
  db: Db,
  orgId: string,
  input: {
    type: string;
    aggregateType: string;
    aggregateId: string;
    dedupeKey: string;
    payload: Record<string, unknown>;
    delayMs?: number;
  },
) {
  const id = newId("evt");
  const now = new Date();
  await db.prepare(`INSERT INTO outbox_events
    (id, org_id, event_type, aggregate_type, aggregate_id, dedupe_key, payload_json,
     status, attempts, available_at, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
   ON CONFLICT(org_id, dedupe_key) DO NOTHING`).run(id,
  orgId,
  input.type,
  input.aggregateType,
  input.aggregateId,
  input.dedupeKey,
  JSON.stringify(input.payload),
  new Date(now.getTime() + (input.delayMs ?? 0)).toISOString(),
  now.toISOString(),);
  const row = await db
    .prepare("SELECT id FROM outbox_events WHERE org_id = ? AND dedupe_key = ?")
    .get<{ id: string }>(orgId, input.dedupeKey);
  return row?.id ?? id;
}

export const LOCAL_CONSUMER = "ledger.activity";

/**
 * Dispatch pending outbox events to registered consumers exactly once per
 * (event, consumer). Safe to call repeatedly and from concurrent workers.
 */
export async function dispatchOutbox(
  limit = 50,
) {
  return transaction(async (db) => {
    const now = new Date().toISOString();
    const rows = await db
      .prepare(
        `SELECT * FROM outbox_events
         WHERE status = 'pending' AND available_at <= ?
         ORDER BY created_at LIMIT ?`,
      )
      .all<OutboxEvent>(now, limit);
    let delivered = 0;
    let failed = 0;
    for (const event of rows) {
      try {
        const inserted = await db.prepare(`INSERT INTO outbox_deliveries (id, org_id, event_id, consumer, delivered_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(event_id, consumer) DO NOTHING`).run(newId("dlv"), event.org_id, event.id, LOCAL_CONSUMER, now);
        if (inserted.changes > 0) {
          await db.prepare(`UPDATE outbox_events SET status = 'delivered', attempts = attempts + 1,
           delivered_at = ?, last_error = NULL WHERE id = ?`).run(now, event.id);
          delivered += 1;
        } else {
          await db.prepare("UPDATE outbox_events SET status = 'delivered', delivered_at = ? WHERE id = ?").run(now, event.id);
        }
      } catch (err) {
        const attempts = event.attempts + 1;
        await db.prepare(`UPDATE outbox_events SET attempts = ?, status = ?, last_error = ?, available_at = ?
         WHERE id = ?`).run(attempts,
        attempts >= 5 ? "failed" : "pending",
        err instanceof Error ? err.message : String(err),
        new Date(Date.now() + Math.min(60_000, 2 ** attempts * 1000)).toISOString(),
        event.id,);
        failed += 1;
      }
    }
    return { processed: rows.length, delivered, failed };
  });
}

export async function outboxBacklog() {
  const row = await getDb()
    .prepare("SELECT COUNT(*) AS c FROM outbox_events WHERE status = 'pending'")
    .get<{ c: number }>();
  return row?.c ?? 0;
}
