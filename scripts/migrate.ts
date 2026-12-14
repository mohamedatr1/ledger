import { closeDb, getDb } from "@/db";

async function main() {
  try {
    process.loadEnvFile?.(".env.local");
  } catch {
    // optional
  }
  const db = getDb();
  const row = await db
    .prepare("SELECT COUNT(*) AS count, MAX(version) AS version FROM schema_migrations")
    .get<{ count: number; version: number | null }>();
  console.log(
    JSON.stringify(
      {
        engine: "postgresql",
        migrations: row?.count ?? 0,
        schemaVersion: row?.version ?? null,
        databaseUrl: (process.env.DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/ledger").replace(
          /:\/\/[^@]+@/,
          "://***@",
        ),
      },
      null,
      2,
    ),
  );
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
