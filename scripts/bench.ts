/**
 * Reproducible local PostgreSQL benchmark.
 * Resets the dedicated ledger_bench database, generates a dataset and measures
 * warm service calls. Run: npm run bench
 */
import os from "node:os";
import { performance } from "node:perf_hooks";

try {
  process.loadEnvFile?.(".env.local");
} catch {
  // optional
}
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

process.env.DATABASE_URL =
  process.env.BENCH_DATABASE_URL ||
  siblingDatabaseUrl(process.env.DATABASE_URL, "ledger_bench");
process.env.LEDGER_AUDIT_KEY = process.env.LEDGER_AUDIT_KEY || "bench-audit-key";

import { closeDb, getDb, nowIso, resetDatabase, transaction } from "@/db";
import { hashPassword } from "@/lib/password";
import { newId, sha256Hex } from "@/lib/ids";
import { createOrganization } from "@/server/orgs";
import { createCustomer, listCustomers } from "@/server/customers";
import { createInvoice, listInvoices } from "@/server/invoices";
import { allocatePayment, listPayments, paymentMethodDistribution, recordPayment } from "@/server/payments";
import { dashboard, collectionsSeries, reportData, resolveRange, agingReport } from "@/server/reports";
import { trialBalance } from "@/server/ledger";
import { getCandidates, listStatementTransactions, reconciliationSummary } from "@/server/reconciliation";
import { createExceptionRecord, listExceptions } from "@/server/exceptions";
import { verifyAuditChain } from "@/server/audit";
import type { ServiceActor } from "@/lib/actor";

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function measure(name: string, fn: () => Promise<unknown>, iterations = 25) {
  for (let i = 0; i < 3; i += 1) await fn();
  const times: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }
  return {
    name,
    iterations,
    p50ms: Number(percentile(times, 50).toFixed(2)),
    p95ms: Number(percentile(times, 95).toFixed(2)),
    maxMs: Number(Math.max(...times).toFixed(2)),
    minMs: Number(Math.min(...times).toFixed(2)),
  };
}

async function main() {
  await resetDatabase();
  const db = getDb();
  const now = nowIso();
  const userId = newId("usr");
  await db
    .prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(userId, "bench@ledger.test", "Benchmark Operator", hashPassword("benchmark-password-2026"), now);
  const org = await createOrganization(
    { name: "Benchmark Company", baseCurrency: "USD", invoicePrefix: "BEN" },
    userId,
    "Benchmark Operator",
  );
  const actor: ServiceActor = {
    userId,
    userName: "Benchmark Operator",
    orgId: org.id,
    role: "owner",
  };

  const today = new Date();
  const dateAt = (offset: number) =>
    new Date(today.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  const customers: Awaited<ReturnType<typeof createCustomer>>[] = [];
  for (let i = 0; i < 120; i += 1) {
    customers.push(
      await createCustomer(actor, {
        name: `Benchmark Customer ${String(i + 1).padStart(3, "0")}`,
        email: `customer${i + 1}@benchmark.test`,
        externalRef: `BEN-C${i + 1}`,
      }),
    );
  }

  const invoices: Array<{ id: string; customerId: string }> = [];
  for (let i = 0; i < 800; i += 1) {
    const customer = customers[i % customers.length];
    const offset = -Math.floor((i / 800) * 150);
    const invoice = await createInvoice(actor, {
      customerId: customer.id,
      issueDate: dateAt(offset),
      dueDate: dateAt(offset + 30),
      taxRateBps: i % 4 === 0 ? 800 : 0,
      lines: [
        {
          description: `Monthly services ${i + 1}`,
          quantity: 1,
          unitPriceMinor: 25_000 + (i % 40) * 2_500,
        },
      ],
    });
    invoices.push({ id: invoice.id, customerId: customer.id });
  }

  for (let i = 0; i < 600; i += 1) {
    const customer = customers[i % customers.length];
    const payment = await recordPayment(actor, {
      customerId: customer.id,
      amountMinor: 20_000 + (i % 30) * 5_000,
      method: ["bank_transfer", "card", "check", "cash", "direct_debit"][i % 5] as "bank_transfer",
      receivedAt: dateAt(-(i % 90)),
      reference: `BEN-PAY-${i + 1}`,
    });
    if (i < 500) {
      try {
        await allocatePayment(actor, {
          paymentId: payment.paymentId,
          invoiceId: invoices[i].id,
          amountMinor: 20_000,
        });
      } catch {
        // Invoice may already be settled; benchmark data does not require exact coverage.
      }
    }
  }

  const importId = newId("imp");
  const importCsv = "bench";
  await db
    .prepare(
      `INSERT INTO statement_imports
        (id, org_id, filename, size_bytes, sha256, status, row_count, valid_count, imported_count,
         mapping_json, created_by, created_at, confirmed_at, confirmed_by)
       VALUES (?, ?, 'benchmark-statement.csv', ?, ?, 'confirmed', ?, ?, ?, '{}', ?, ?, ?, ?)`,
    )
    .run(importId, org.id, importCsv.length, sha256Hex(importCsv), 3000, 3000, 3000, userId, now, now, userId);

  await transaction(async (tx) => {
    const insertStatement = tx.prepare(
      `INSERT INTO statement_transactions
        (id, org_id, import_id, row_number, txn_date, description, amount_minor, currency, external_ref,
         counterparty, fingerprint, status, raw_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'USD', ?, ?, ?, 'unmatched', '{}', ?)`,
    );
    for (let i = 0; i < 3000; i += 1) {
      const date = dateAt(-(i % 120));
      const amount = i === 7 ? 123_456 : 10_000 + (i % 200) * 750;
      const reference = i === 7 ? "BENCH-CANDIDATE" : `BEN-S-${i + 1}`;
      await insertStatement.run(
        newId("stx"),
        org.id,
        importId,
        i + 1,
        date,
        `Statement row ${i + 1}`,
        amount,
        reference,
        `Counterparty ${i % 25}`,
        sha256Hex(`bench-${i}`),
        now,
      );
    }
  });

  await recordPayment(actor, {
    customerId: customers[0].id,
    amountMinor: 123_456,
    method: "bank_transfer",
    receivedAt: dateAt(-7),
    reference: "BENCH-CANDIDATE",
  });

  await transaction(async (tx) => {
    for (let i = 0; i < 200; i += 1) {
      await createExceptionRecord(tx, actor, {
        type: i % 3 === 0 ? "unmatched_transaction" : i % 3 === 1 ? "ambiguous_match" : "import_validation",
        severity: i % 10 === 0 ? "high" : "low",
        title: `Benchmark exception ${i + 1}`,
        description: "Generated benchmark exception for list and queue performance.",
        subjectType: "statement_transaction",
        subjectId: "bench",
      });
    }
  });

  // Refresh planner statistics after the synthetic load so measurements do not
  // depend on whether autovacuum happened to analyze the empty adjustment table.
  await db.exec("ANALYZE");

  const candidateTxn = (await db
    .prepare("SELECT id FROM statement_transactions WHERE external_ref = 'BENCH-CANDIDATE'")
    .get()) as { id: string };
  const range = resolveRange(dateAt(-90), dateAt(0));

  const reads = [
    await measure("dashboard", () => dashboard(actor)),
    await measure("invoice list · page 1", () => listInvoices(actor, { page: 1, pageSize: 25 })),
    await measure("customer list · page 1", () => listCustomers(actor, { page: 1, pageSize: 25 })),
    await measure("payment list · page 1", () => listPayments(actor, { page: 1, pageSize: 25 })),
    await measure("statement queue · page 1", () =>
      listStatementTransactions(actor, { page: 1, pageSize: 25 }),
    ),
    await measure("reconciliation candidates", () => getCandidates(actor, candidateTxn.id), 15),
    await measure("reconciliation summary", () => reconciliationSummary(actor)),
    await measure("collections · 90 days", () => collectionsSeries(actor, range)),
    await measure("aging report", () => agingReport(actor)),
    await measure("trial balance", () => trialBalance(actor)),
    await measure("exception queue · page 1", () => listExceptions(actor, { page: 1, pageSize: 25 })),
    await measure("report payload · collections", () => reportData(actor, "collections", range)),
    await measure("audit chain verification", () => verifyAuditChain(db, org.id), 5),
  ];

  const writeSamples: number[] = [];
  for (let i = 0; i < 20; i += 1) {
    const start = performance.now();
    await recordPayment(actor, {
      customerId: customers[i].id,
      amountMinor: 5000 + i,
      method: "cash",
      reference: `BENCH-WRITE-${i}`,
    });
    writeSamples.push(performance.now() - start);
  }
  const write = {
    name: "record payment (write + journal + audit + outbox)",
    iterations: writeSamples.length,
    p50ms: Number(percentile(writeSamples, 50).toFixed(2)),
    p95ms: Number(percentile(writeSamples, 95).toFixed(2)),
    maxMs: Number(Math.max(...writeSamples).toFixed(2)),
    minMs: Number(Math.min(...writeSamples).toFixed(2)),
  };

  const count = async (sql: string) =>
    (await db.prepare(sql).get<{ c: number }>())?.c ?? 0;
  const counts = {
    organizations: await count("SELECT COUNT(*) AS c FROM organizations"),
    customers: await count("SELECT COUNT(*) AS c FROM customers"),
    invoices: await count("SELECT COUNT(*) AS c FROM invoices"),
    payments: await count("SELECT COUNT(*) AS c FROM payments"),
    allocations: await count("SELECT COUNT(*) AS c FROM allocations"),
    journals: await count("SELECT COUNT(*) AS c FROM journal_entries"),
    journalLines: await count("SELECT COUNT(*) AS c FROM journal_lines"),
    statementTransactions: await count("SELECT COUNT(*) AS c FROM statement_transactions"),
    exceptions: await count("SELECT COUNT(*) AS c FROM exceptions"),
    auditEvents: await count("SELECT COUNT(*) AS c FROM audit_events"),
  };
  const version = (await db.prepare("SELECT version() AS v").get<{ v: string }>())?.v ?? "unknown";
  const dbSize = (await db
    .prepare("SELECT pg_size_pretty(pg_database_size(current_database())) AS size")
    .get<{ size: string }>())?.size;
  const cpu = os.cpus()[0];

  console.log(
    JSON.stringify(
      {
        generatedAt: nowIso(),
        environment: {
          node: process.version,
          platform: `${os.platform()} ${os.release()}`,
          arch: process.arch,
          cpu: cpu?.model ?? "unknown",
          cores: os.cpus().length,
          memoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
          database: version,
          databaseSize: dbSize,
          dbEngine: "PostgreSQL, connection pool, serialized write transactions",
        },
        dataset: counts,
        notes: [
          "Single-process, warm-cache measurements including database access.",
          "Read iterations: 25 unless stated; three warm-up runs discarded.",
          "Writes are sequential; each includes one journal, audit event, outbox event and commit.",
          "Not a concurrency or network benchmark; HTTP/UI latency is additional.",
        ],
        reads,
        write,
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
