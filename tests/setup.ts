(process.env as Record<string, string>).NODE_ENV = "test";
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL || "postgresql://postgres@127.0.0.1:55432/ledger_test";
process.env.LEDGER_AUDIT_KEY = "test-audit-key";
process.env.LEDGER_INTERNAL_TOKEN = "test-internal-token";
