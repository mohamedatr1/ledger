function siblingDatabaseUrl(base: string | undefined, database: string): string {
  if (!base) return `postgresql://postgres@127.0.0.1:55432/${database}`;
  try {
    const parsed = new URL(base);
    parsed.pathname = `/${database}`;
    return parsed.toString();
  } catch {
    return `postgresql://postgres@127.0.0.1:55432/${database}`;
  }
}

(process.env as Record<string, string>).NODE_ENV = "test";
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL || siblingDatabaseUrl(process.env.DATABASE_URL, "ledger_test");
process.env.LEDGER_AUDIT_KEY = "test-audit-key";
process.env.LEDGER_INTERNAL_TOKEN = "test-internal-token";
