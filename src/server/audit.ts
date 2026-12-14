import { createHmac } from "node:crypto";
import type { Db } from "@/db";
import { newId } from "@/lib/ids";

export interface AuditActor {
  userId: string | null;
  label: string;
  ip?: string | null;
}

export interface AuditInput {
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = stable((value as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return value;
}

function canonical(value: Record<string, unknown>): string {
  return JSON.stringify(stable(value));
}

function auditKey(): string {
  const key = process.env.LEDGER_AUDIT_KEY;
  if (key) return key;
  if (process.env.NODE_ENV === "production") {
    throw new Error("LEDGER_AUDIT_KEY is required to write the audit trail in production");
  }
  return "dev-only-audit-key";
}

function auditDigest(payload: string): string {
  return createHmac("sha256", auditKey()).update(payload).digest("hex");
}

/** Append an audit event to the per-organization hash chain. */
export async function recordAudit(
  db: Db,
  orgId: string,
  actor: AuditActor,
  input: AuditInput,
) {
  const id = newId("aud");
  const createdAt = new Date().toISOString();
  const last = await db
    .prepare("SELECT hash FROM audit_events WHERE org_id = ? ORDER BY seq DESC LIMIT 1")
    .get<{ hash: string }>(orgId);
  const prevHash = last?.hash ?? null;
  const metadata = input.metadata ?? {};
  const hash = auditDigest(
    canonical({
      id,
      orgId,
      prevHash,
      actorUserId: actor.userId,
      actorLabel: actor.label,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      summary: input.summary,
      metadata,
      ip: actor.ip ?? null,
      createdAt,
    }),
  );
  await db.prepare(`INSERT INTO audit_events
    (id, org_id, actor_user_id, actor_label, action, entity_type, entity_id, summary,
     metadata_json, ip, created_at, prev_hash, hash)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id,
  orgId,
  actor.userId,
  actor.label,
  input.action,
  input.entityType,
  input.entityId,
  input.summary,
  JSON.stringify(metadata),
  actor.ip ?? null,
  createdAt,
  prevHash,
  hash,);
  return id;
}

export interface AuditRow {
  id: string;
  actor_label: string;
  action: string;
  entity_type: string;
  entity_id: string;
  summary: string;
  metadata_json: string;
  ip: string | null;
  created_at: string;
  prev_hash: string | null;
  hash: string;
}

export async function verifyAuditChain(
  db: Db,
  orgId: string,
) {
  const rows = await db
    .prepare(
      `SELECT id, actor_label, action, entity_type, entity_id, summary, metadata_json, ip,
              created_at, prev_hash, hash, actor_user_id
       FROM audit_events WHERE org_id = ? ORDER BY seq ASC`,
    )
    .all<AuditRow & { actor_user_id: string | null }>(orgId);
  let prev: string | null = null;
  for (const row of rows) {
    const expected = auditDigest(
      canonical({
        id: row.id,
        orgId,
        prevHash: prev,
        actorUserId: row.actor_user_id,
        actorLabel: row.actor_label,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        summary: row.summary,
        metadata: JSON.parse(row.metadata_json),
        ip: row.ip,
        createdAt: row.created_at,
      }),
    );
    if (row.prev_hash !== prev) {
      return { ok: false, checked: rows.length, brokenAt: row.id, reason: "previous hash mismatch" };
    }
    if (row.hash !== expected) {
      return { ok: false, checked: rows.length, brokenAt: row.id, reason: "hash mismatch" };
    }
    prev = row.hash;
  }
  return { ok: true, checked: rows.length };
}
