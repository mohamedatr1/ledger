import { getDb, nowIso, transaction, type Db } from "@/db";
import { AppError, notFound, validation } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { requireCapability, type ServiceActor } from "@/lib/actor";
import { recordAudit } from "@/server/audit";
import { emitEvent } from "@/server/outbox";
import { escapeLike } from "@/server/customers";

export const EXCEPTION_TYPES = [
  "unmatched_transaction",
  "ambiguous_match",
  "duplicate_candidate",
  "import_validation",
  "overpayment",
  "underpayment",
  "reversal",
  "suspicious_activity",
] as const;
export type ExceptionType = (typeof EXCEPTION_TYPES)[number];

export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const EXCEPTION_STATUSES = ["open", "in_review", "resolved", "dismissed"] as const;
export type ExceptionStatus = (typeof EXCEPTION_STATUSES)[number];

export interface ExceptionRow {
  id: string;
  org_id: string;
  type: ExceptionType;
  severity: Severity;
  status: ExceptionStatus;
  title: string;
  description: string;
  subject_type: string | null;
  subject_id: string | null;
  assignee_user_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  resolution_note: string | null;
}

export interface CreateExceptionInput {
  type: ExceptionType;
  severity: Severity;
  title: string;
  description: string;
  subjectType?: string | null;
  subjectId?: string | null;
  assigneeUserId?: string | null;
}

export async function createExceptionRecord(
  db: Db,
  actor: ServiceActor,
  input: CreateExceptionInput,
) {
  if (!EXCEPTION_TYPES.includes(input.type)) throw validation("Unknown exception type");
  if (!SEVERITIES.includes(input.severity)) throw validation("Unknown severity");
  if (!input.title.trim()) throw validation("Exception title is required");
  const id = newId("exc");
  const now = nowIso();
  await db.prepare(`INSERT INTO exceptions
    (id, org_id, type, severity, status, title, description, subject_type, subject_id,
     assignee_user_id, created_by, created_at, updated_at)
   VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?)`).run(id,
  actor.orgId,
  input.type,
  input.severity,
  input.title.trim().slice(0, 200),
  input.description.trim(),
  input.subjectType ?? null,
  input.subjectId ?? null,
  input.assigneeUserId ?? null,
  actor.userId,
  now,
  now,);
  await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
    action: "exception.created",
    entityType: "exception",
    entityId: id,
    summary: `Exception opened: ${input.title}`,
    metadata: { type: input.type, severity: input.severity, subjectType: input.subjectType, subjectId: input.subjectId },
  });
  await emitEvent(db, actor.orgId, {
    type: "exception.opened",
    aggregateType: "exception",
    aggregateId: id,
    dedupeKey: `exception.opened:${id}`,
    payload: { exceptionId: id, type: input.type, severity: input.severity },
  });
  return id;
}

export async function createException(actor: ServiceActor, input: CreateExceptionInput) {
  requireCapability(actor, "exceptions:write");
  return await transaction(async (db) => createExceptionRecord(db, actor, input));
}

export interface ExceptionListRow extends ExceptionRow {
  assignee_name: string | null;
  created_by_name: string;
  comment_count: number;
}

export async function listExceptions(
  actor: ServiceActor,
  query: {
    status?: string;
    type?: string;
    severity?: string;
    assignee?: string;
    q?: string;
    page: number;
    pageSize: number;
  },
) {
  const db = getDb();
  const conditions = ["e.org_id = ?"];
  const params: unknown[] = [actor.orgId];
  if (query.status) {
    conditions.push("e.status = ?");
    params.push(query.status);
  }
  if (query.type) {
    conditions.push("e.type = ?");
    params.push(query.type);
  }
  if (query.severity) {
    conditions.push("e.severity = ?");
    params.push(query.severity);
  }
  if (query.assignee === "unassigned") conditions.push("e.assignee_user_id IS NULL");
  else if (query.assignee) {
    conditions.push("e.assignee_user_id = ?");
    params.push(query.assignee);
  }
  if (query.q) {
    conditions.push("(e.title LIKE ? ESCAPE '\\' OR e.description LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLike(query.q)}%`;
    params.push(pattern, pattern);
  }
  const where = conditions.join(" AND ");
  const total = (
    await db.prepare(`SELECT COUNT(*) AS c FROM exceptions e WHERE ${where}`).get(...params) as { c: number }
  ).c;
  const rows = await db.prepare(`SELECT e.*, a.name AS assignee_name, u.name AS created_by_name,
    (SELECT COUNT(*) FROM exception_comments c WHERE c.exception_id = e.id) AS comment_count
   FROM exceptions e
   LEFT JOIN users a ON a.id = e.assignee_user_id
   JOIN users u ON u.id = e.created_by
   WHERE ${where}
   ORDER BY CASE e.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
            e.created_at DESC
   LIMIT ? OFFSET ?`).all(...params, query.pageSize, (query.page - 1) * query.pageSize) as ExceptionListRow[];
  const counts = await db.prepare("SELECT status, COUNT(*) AS c FROM exceptions WHERE org_id = ? GROUP BY status").all(actor.orgId) as Array<{ status: string; c: number }>;
  return {
    rows,
    total,
    counts: Object.fromEntries(counts.map((r) => [r.status, r.c])),
  };
}

export async function getException(actor: ServiceActor, exceptionId: string) {
  const db = getDb();
  const exception = await db.prepare(`SELECT e.*, a.name AS assignee_name, u.name AS created_by_name
   FROM exceptions e LEFT JOIN users a ON a.id = e.assignee_user_id
   JOIN users u ON u.id = e.created_by
   WHERE e.id = ? AND e.org_id = ?`).get(exceptionId, actor.orgId) as (ExceptionRow & {
    assignee_name: string | null;
    created_by_name: string;
  }) | undefined;
  if (!exception) throw notFound("Exception");
  const comments = await db.prepare(`SELECT c.*, u.name AS author_name FROM exception_comments c
   JOIN users u ON u.id = c.author_user_id
   WHERE c.exception_id = ? ORDER BY c.created_at`).all(exceptionId);
  return { exception, comments };
}

const TRANSITIONS: Record<ExceptionStatus, ExceptionStatus[]> = {
  open: ["in_review", "resolved", "dismissed"],
  in_review: ["open", "resolved", "dismissed"],
  resolved: [],
  dismissed: [],
};

export async function updateException(
  actor: ServiceActor,
  exceptionId: string,
  input: {
    status?: ExceptionStatus;
    severity?: Severity;
    assigneeUserId?: string | null;
    comment?: string | null;
    resolutionNote?: string | null;
  },
) {
  requireCapability(actor, "exceptions:write");
  await transaction(async (db) => {
    const existing = await db.prepare("SELECT * FROM exceptions WHERE id = ? AND org_id = ?").get(exceptionId, actor.orgId) as ExceptionRow | undefined;
    if (!existing) throw notFound("Exception");
    const now = nowIso();
    let status = existing.status;
    if (input.status && input.status !== existing.status) {
      if (!TRANSITIONS[existing.status].includes(input.status)) {
        throw new AppError(
          "invalid_transition",
          409,
          `Cannot move an exception from ${existing.status} to ${input.status}`,
        );
      }
      status = input.status;
    }
    if (input.severity && !SEVERITIES.includes(input.severity)) throw validation("Unknown severity");
    const assignee =
      input.assigneeUserId === undefined
        ? existing.assignee_user_id
        : input.assigneeUserId && input.assigneeUserId.trim().length > 0
          ? input.assigneeUserId.trim()
          : null;
    if (assignee) {
      const member = await db.prepare("SELECT 1 FROM memberships WHERE org_id = ? AND user_id = ?").get(actor.orgId, assignee);
      if (!member) throw validation("Assignee must be a member of this organization");
    }
    const resolutionNote =
      input.resolutionNote === undefined ? existing.resolution_note : input.resolutionNote?.trim() || null;
    const terminal = status === "resolved" || status === "dismissed";
    if (terminal && !resolutionNote) {
      throw validation("A resolution note is required to close an exception");
    }
    await db.prepare(`UPDATE exceptions SET status = ?, severity = ?, assignee_user_id = ?, resolution_note = ?,
      updated_at = ?, resolved_at = ? WHERE id = ?`).run(status,
    input.severity ?? existing.severity,
    assignee,
    resolutionNote,
    now,
    terminal ? existing.resolved_at ?? now : null,
    exceptionId,);
    if (status !== existing.status) {
      await db.prepare(`INSERT INTO exception_comments (id, org_id, exception_id, author_user_id, kind, body, created_at)
       VALUES (?, ?, ?, ?, 'status_change', ?, ?)`).run(newId("excm"),
      actor.orgId,
      exceptionId,
      actor.userId,
      `Status changed from ${existing.status} to ${status}`,
      now,);
    }
    if (input.comment?.trim()) {
      await db.prepare(`INSERT INTO exception_comments (id, org_id, exception_id, author_user_id, kind, body, created_at)
       VALUES (?, ?, ?, ?, 'comment', ?, ?)`).run(newId("excm"), actor.orgId, exceptionId, actor.userId, input.comment.trim(), now);
    }
    if (terminal && status !== existing.status) {
      await db.prepare(`INSERT INTO exception_comments (id, org_id, exception_id, author_user_id, kind, body, created_at)
       VALUES (?, ?, ?, ?, 'resolution', ?, ?)`).run(newId("excm"), actor.orgId, exceptionId, actor.userId, resolutionNote!, now);
    }
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "exception.updated",
      entityType: "exception",
      entityId: exceptionId,
      summary: `Exception updated${status !== existing.status ? ` → ${status}` : ""}`,
      metadata: { status, severity: input.severity ?? existing.severity },
    });
    if (status !== existing.status) {
      await emitEvent(db, actor.orgId, {
        type: "exception.updated",
        aggregateType: "exception",
        aggregateId: exceptionId,
        dedupeKey: `exception.updated:${exceptionId}:${status}:${now}`,
        payload: { exceptionId, status },
      });
    }
  });
}

export async function addExceptionComment(actor: ServiceActor, exceptionId: string, body: string) {
  requireCapability(actor, "exceptions:write");
  const clean = body.trim();
  if (clean.length < 2) throw validation("Comment is too short");
  await transaction(async (db) => {
    const exists = await db.prepare("SELECT 1 FROM exceptions WHERE id = ? AND org_id = ?").get(exceptionId, actor.orgId);
    if (!exists) throw notFound("Exception");
    await db.prepare(`INSERT INTO exception_comments (id, org_id, exception_id, author_user_id, kind, body, created_at)
     VALUES (?, ?, ?, ?, 'comment', ?, ?)`).run(newId("excm"), actor.orgId, exceptionId, actor.userId, clean, nowIso());
    await db.prepare("UPDATE exceptions SET updated_at = ? WHERE id = ?").run(nowIso(), exceptionId);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "exception.commented",
      entityType: "exception",
      entityId: exceptionId,
      summary: "Comment added to exception",
    });
  });
}

export async function openExceptionCounts(actor: ServiceActor) {
  const db = getDb();
  const rows = await db.prepare(`SELECT severity, COUNT(*) AS c FROM exceptions
   WHERE org_id = ? AND status IN ('open','in_review') GROUP BY severity`).all(actor.orgId) as Array<{ severity: string; c: number }>;
  return Object.fromEntries(rows.map((r) => [r.severity, r.c]));
}
