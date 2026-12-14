import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { Pool, types, type PoolClient, type QueryResult } from "pg";

// BIGINT / COUNT / BIGSERIAL values are within the application's safe range.
types.setTypeParser(20, (value: string) => Number(value));
types.setTypeParser(1700, (value: string) => Number(value));

export interface RunResult {
  changes: number;
}

type Queryable = Pick<PoolClient, "query">;

const globalForDb = globalThis as unknown as {
  __ledgerPool?: Pool;
  __ledgerPoolUrl?: string;
  __ledgerMigrations?: Promise<void>;
};

const txStore = new AsyncLocalStorage<PoolClient>();

export function resolveDatabaseUrl(): string {
  return process.env.DATABASE_URL || "postgresql://postgres@127.0.0.1:55432/ledger";
}

function toPgSql(sql: string): string {
  let out = "";
  let index = 0;
  let inString = false;
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      if (inString && sql[i + 1] === "'") {
        out += "''";
        i += 2;
        continue;
      }
      inString = !inString;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "?" && !inString) {
      index += 1;
      out += `$${index}`;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

class Statement {
  constructor(private readonly sql: string, private readonly client?: PoolClient) {}

  private async runQuery(params: unknown[]): Promise<QueryResult> {
    await ensureMigrations();
    const executor: Queryable = this.client ?? getPool();
    return executor.query(toPgSql(this.sql), params as unknown[]);
  }

  async all<T = Record<string, unknown>>(...params: unknown[]): Promise<T[]> {
    const result = await this.runQuery(params);
    return result.rows as T[];
  }

  async get<T = Record<string, unknown>>(...params: unknown[]): Promise<T | undefined> {
    const result = await this.runQuery(params);
    return result.rows[0] as T | undefined;
  }

  async run(...params: unknown[]): Promise<RunResult> {
    const result = await this.runQuery(params);
    return { changes: result.rowCount ?? 0 };
  }
}

export class Db {
  constructor(private readonly client?: PoolClient) {}

  prepare(sql: string): Statement {
    return new Statement(sql, this.client);
  }

  async exec(sql: string): Promise<void> {
    await ensureMigrations();
    if (this.client) {
      await this.client.query(sql);
      return;
    }
    const client = await getPool().connect();
    try {
      await client.query(sql);
    } finally {
      client.release();
    }
  }
}

export type { PoolClient };

export function getPool(): Pool {
  const url = resolveDatabaseUrl();
  if (globalForDb.__ledgerPool && globalForDb.__ledgerPoolUrl === url) {
    return globalForDb.__ledgerPool;
  }
  const pool = new Pool({
    connectionString: url,
    max: Number(process.env.PGPOOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: "ledger",
  });
  pool.on("error", (err) => {
    console.error(JSON.stringify({ level: "error", msg: "postgres pool error", error: err.message }));
  });
  globalForDb.__ledgerPool = pool;
  globalForDb.__ledgerPoolUrl = url;
  return pool;
}

/** Returns a query facade bound to the current transaction, when there is one. */
export function getDb(): Db {
  return new Db(txStore.getStore());
}

function migrationDir(): string {
  return path.join(process.cwd(), "src", "db", "migrations");
}

export async function runMigrations(pool: Pool = getPool()): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(910002)");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )`);
    const files = fs
      .readdirSync(migrationDir())
      .filter((file) => file.endsWith(".sql"))
      .sort();
    const applied = new Set(
      (await client.query<{ version: number }>("SELECT version FROM schema_migrations")).rows.map(
        (row) => row.version,
      ),
    );
    for (const file of files) {
      const match = /^(\d+)_/.exec(file);
      if (!match) continue;
      const version = Number(match[1]);
      if (applied.has(version)) continue;
      const sql = fs.readFileSync(path.join(migrationDir(), file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)", [
          version,
          file,
          new Date().toISOString(),
        ]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(910002)").catch(() => undefined);
    client.release();
  }
}

export function ensureMigrations(): Promise<void> {
  if (txStore.getStore()) return Promise.resolve();
  if (!globalForDb.__ledgerMigrations) {
    globalForDb.__ledgerMigrations = runMigrations().catch((err) => {
      globalForDb.__ledgerMigrations = undefined;
      throw err;
    });
  }
  return globalForDb.__ledgerMigrations;
}

let savepointCounter = 0;

/**
 * Serialised write transaction.
 *
 * PostgreSQL uses a transaction-scoped advisory lock so allocation/refund
 * capacity checks cannot race (the same role SQLite's BEGIN IMMEDIATE played).
 * This is deliberately conservative for the single-workspace deployment target.
 * Nested calls become savepoints on the same connection.
 */
export async function transaction<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  await ensureMigrations();
  const existing = txStore.getStore();
  if (existing) {
    savepointCounter += 1;
    const name = `sp_${savepointCounter}`;
    await existing.query(`SAVEPOINT ${name}`);
    try {
      const result = await fn(new Db(existing));
      await existing.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (err) {
      await existing.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await existing.query(`RELEASE SAVEPOINT ${name}`);
      throw err;
    }
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(910001)");
    const result = await txStore.run(client, () => fn(new Db(client)));
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function closeDb(): Promise<void> {
  if (globalForDb.__ledgerPool) {
    await globalForDb.__ledgerPool.end();
    globalForDb.__ledgerPool = undefined;
    globalForDb.__ledgerPoolUrl = undefined;
    globalForDb.__ledgerMigrations = undefined;
  }
}

export async function resetDatabase(): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
  } finally {
    client.release();
  }
  globalForDb.__ledgerMigrations = undefined;
  await runMigrations();
}

export async function databaseHealth(): Promise<{ ok: boolean; version: string }> {
  const row = await getPool().query<{ v: string }>("SELECT version() AS v");
  return { ok: true, version: row.rows[0].v };
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDays(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}
