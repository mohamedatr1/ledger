/**
 * Create the local PostgreSQL databases used by development and the test suites.
 * Safe to run repeatedly: existing databases are reported and left untouched.
 */
import { Client } from "pg";

type Target = { label: string; url: string };

function quoteIdent(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
}

function adminConnectionString(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = "/postgres";
  return parsed.toString();
}

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

async function main() {
  try {
    process.loadEnvFile?.(".env.local");
  } catch {
    // optional
  }

  // Sibling databases default to the same server as DATABASE_URL (same
  // host, port and credentials, different database name). Hard-coding a
  // local port here breaks CI, where only DATABASE_URL is pointed at the
  // service container; explicit TEST_/E2E_/BENCH_ URLs still win.
  const developmentUrl =
    process.env.DATABASE_URL || "postgresql://postgres@127.0.0.1:55432/ledger";

  const targets: Target[] = [
    {
      label: "development",
      url: developmentUrl,
    },
    {
      label: "test",
      url: process.env.TEST_DATABASE_URL || withDatabase(developmentUrl, "ledger_test"),
    },
    {
      label: "e2e",
      url: process.env.E2E_DATABASE_URL || withDatabase(developmentUrl, "ledger_e2e"),
    },
    {
      label: "benchmark",
      url: process.env.BENCH_DATABASE_URL || withDatabase(developmentUrl, "ledger_bench"),
    },
  ];

  for (const target of targets) {
    const name = databaseName(target.url);
    if (!name) continue;
    const client = new Client({
      connectionString: adminConnectionString(target.url),
      application_name: "ledger-db-create",
    });
    await client.connect();
    try {
      const existing = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
      if (existing.rowCount) {
        console.log(`exists   ${target.label.padEnd(11)} ${name}`);
        continue;
      }
      await client.query(`CREATE DATABASE ${quoteIdent(name)}`);
      console.log(`created  ${target.label.padEnd(11)} ${name}`);
    } finally {
      await client.end();
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
