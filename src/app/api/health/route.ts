import { getDb } from "@/db";
import { outboxBacklog } from "@/server/outbox";
import { databaseHealth } from "@/db";
import { isInternalAuthorized } from "@/server/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const db = getDb();
    const migrations = await db
      .prepare("SELECT COUNT(*) AS c, MAX(version) AS version FROM schema_migrations")
      .get<{ c: number; version: number | null }>();
    await databaseHealth();
    const backlog = await outboxBacklog();
    const detailed = isInternalAuthorized(req);
    return Response.json(
      {
        status: "ok",
        service: "ledger",
        version: "1.0.0",
        database: detailed
          ? {
              engine: "postgresql",
              integrity: "ok",
              migrations: migrations?.c ?? 0,
              schemaVersion: migrations?.version ?? null,
            }
          : { integrity: "ok" },
        ...(detailed ? { outboxBacklog: backlog } : {}),
        time: new Date().toISOString(),
      },
      { status: 200 },
    );
  } catch {
    return Response.json(
      {
        status: "unavailable",
        service: "ledger",
        error: "database unavailable",
        time: new Date().toISOString(),
      },
      { status: 503 },
    );
  }
}
