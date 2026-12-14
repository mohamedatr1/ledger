import { getDb } from "@/db";
import { pageMeta, readPage, withAuth } from "@/server/http";
import { escapeLike } from "@/server/customers";

export const GET = withAuth({ capability: "audit:read" }, async ({ req, actor }) => {
  const search = new URL(req.url).searchParams;
  const page = readPage(search);
  const conditions = ["org_id = ?"];
  const params: unknown[] = [actor.orgId];
  if (search.get("action")) {
    conditions.push("action LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(search.get("action")!)}%`);
  }
  if (search.get("entityType")) {
    conditions.push("entity_type = ?");
    params.push(search.get("entityType"));
  }
  if (search.get("q")) {
    conditions.push("summary LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(search.get("q")!)}%`);
  }
  if (search.get("from")) {
    conditions.push("substr(created_at, 1, 10) >= ?");
    params.push(search.get("from"));
  }
  if (search.get("to")) {
    conditions.push("substr(created_at, 1, 10) <= ?");
    params.push(search.get("to"));
  }
  const where = conditions.join(" AND ");
  const db = getDb();
  const total = (
    await db.prepare(`SELECT COUNT(*) AS c FROM audit_events WHERE ${where}`).get(...params) as { c: number }
  ).c;
  const rows = await db
    .prepare(
      `SELECT id, actor_label, action, entity_type, entity_id, summary, metadata_json, ip,
              created_at, prev_hash, hash
       FROM audit_events WHERE ${where} ORDER BY rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, page.pageSize, (page.page - 1) * page.pageSize);
  return { data: rows, meta: pageMeta(page, total) };
});
