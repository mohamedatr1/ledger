import { createHash } from "node:crypto";
import { getDb, nowIso, transaction, type Db } from "@/db";
import { AppError, notFound, validation } from "@/lib/errors";
import { newId, sha256Hex } from "@/lib/ids";
import { requireCapability, type ServiceActor } from "@/lib/actor";
import {
  CsvError,
  EMPTY_MAPPING,
  detectMapping,
  mappingComplete,
  mappingErrors,
  parseCsv,
  type ImportColumnMapping,
} from "@/lib/csv";
import {
  StatementValueError,
  inferDateFormat,
  parseBankAmount,
  parseStatementDate,
} from "@/lib/statementParsing";
import { recordAudit } from "@/server/audit";
import { emitEvent } from "@/server/outbox";
import { createExceptionRecord } from "@/server/exceptions";
import { escapeLike } from "@/server/customers";

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_COLUMNS = 100;

interface ImportMeta {
  mapping: ImportColumnMapping;
  headers: string[];
  resolvedDateFormat?: string;
}

interface ImportRowRaw {
  id: string;
  row_number: number;
  raw_json: string;
}

export interface ImportRowView {
  id: string;
  row_number: number;
  cells: string[];
  parsed: Record<string, unknown> | null;
  errors: string[];
  status: "valid" | "invalid" | "duplicate";
  fingerprint: string | null;
}

function readMeta(raw: string): ImportMeta {
  try {
    const parsed = JSON.parse(raw) as Partial<ImportMeta>;
    return {
      mapping: { ...EMPTY_MAPPING, ...(parsed.mapping ?? {}) },
      headers: Array.isArray(parsed.headers) ? parsed.headers : [],
      resolvedDateFormat: parsed.resolvedDateFormat,
    };
  } catch {
    return { mapping: { ...EMPTY_MAPPING }, headers: [] };
  }
}

function fingerprintOf(input: {
  date: string;
  amount: number;
  reference: string | null;
  description: string;
}): string {
  return sha256Hex(
    [
      input.date,
      String(input.amount),
      (input.reference ?? "").toLowerCase().trim(),
      input.description.toLowerCase().replace(/\s+/g, " ").trim(),
    ].join("|"),
  );
}

function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "statement.csv";
  return base.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "statement.csv";
}

export interface UploadResult {
  importId: string;
  needsMapping: boolean;
  headers: string[];
  mapping: ImportColumnMapping;
  missing: string[];
  rowCount: number;
}

export async function uploadStatementImport(
  actor: ServiceActor,
  file: { filename: string; size: number; buffer: Buffer },
) {
  requireCapability(actor, "imports:write");
  if (!file.size) throw validation("The uploaded file is empty");
  if (file.size > MAX_IMPORT_BYTES) {
    throw new AppError("validation_error", 413, "Statement files are limited to 5 MB");
  }
  const filename = sanitizeFilename(file.filename);
  if (!/\.(csv|txt|tsv)$/i.test(filename)) {
    throw validation("Upload a .csv, .tsv or .txt bank statement export");
  }
  if (file.buffer[0] === 0xff && file.buffer[1] === 0xfe) {
    throw validation("UTF-16 files are not supported. Save the statement as UTF-8 CSV.");
  }
  if (file.buffer.includes(0x00)) throw validation("The file appears to be binary, not a CSV export");

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(file.buffer);
  } catch {
    throw validation("The file is not valid UTF-8 text");
  }
  let parsed: { delimiter: string; rows: string[][] };
  try {
    parsed = parseCsv(text, undefined, MAX_IMPORT_ROWS);
  } catch (err) {
    if (err instanceof CsvError) throw validation(err.message);
    throw err;
  }
  if (parsed.rows.length === 0) throw validation("No rows were found in the file");
  if (parsed.rows[0].length > MAX_IMPORT_COLUMNS) throw validation("Too many columns in the statement");

  let dataRows = parsed.rows;
  let detected = detectMapping(parsed.rows[0]);
  if (!detected.hasHeader) {
    detected = { ...EMPTY_MAPPING };
  } else {
    dataRows = parsed.rows.slice(1);
  }
  const headers = detected.hasHeader
    ? parsed.rows[0].map((h, i) => h.trim() || `Column ${i + 1}`)
    : parsed.rows[0].map((h, i) => h.trim() || `Column ${i + 1}`);
  if (dataRows.length === 0) throw validation("The file has a header but no data rows");
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw validation(`The file exceeds the ${MAX_IMPORT_ROWS} row import limit`);
  }

  const sha256 = createHash("sha256").update(file.buffer).digest("hex");
  const meta: ImportMeta = { mapping: detected, headers };

  return await transaction(async (db) => {
    const existing = await db.prepare("SELECT id, status, filename FROM statement_imports WHERE org_id = ? AND sha256 = ?").get(actor.orgId, sha256) as { id: string; status: string; filename: string } | undefined;
    let id: string;
    let reused = false;
    if (existing) {
      if (existing.status !== "cancelled" && existing.status !== "failed") {
        throw new AppError(
          "duplicate",
          409,
          `This exact file was already uploaded as import ${existing.id}. Duplicate imports are blocked by file checksum.`,
          { existingImportId: existing.id, status: existing.status },
        );
      }
      // A cancelled/failed upload creates no financial records, so the same bytes
      // can safely reuse the import record instead of being blocked forever.
      id = existing.id;
      reused = true;
      await db.prepare("DELETE FROM import_rows WHERE import_id = ?").run(id);
      await db.prepare(`UPDATE statement_imports
       SET filename = ?, size_bytes = ?, status = 'uploaded', row_count = ?, valid_count = 0,
           invalid_count = 0, duplicate_count = 0, imported_count = 0, mapping_json = ?,
           error_message = NULL, created_by = ?, created_at = ?, confirmed_at = NULL, confirmed_by = NULL
       WHERE id = ?`).run(filename, file.size, dataRows.length, JSON.stringify(meta), actor.userId, nowIso(), id);
    } else {
      id = newId("imp");
      await db.prepare(`INSERT INTO statement_imports
        (id, org_id, filename, size_bytes, sha256, status, row_count, mapping_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'uploaded', ?, ?, ?, ?)`).run(id,
      actor.orgId,
      filename,
      file.size,
      sha256,
      dataRows.length,
      JSON.stringify(meta),
      actor.userId,
      nowIso(),);
    }
    const insertRow = db.prepare(
      `INSERT INTO import_rows
        (id, org_id, import_id, row_number, raw_json, parsed_json, errors_json, status, fingerprint, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, 'invalid', NULL, ?)`,
    );
    const now = nowIso();
    for (const [index, cells] of dataRows.entries()) {
      await insertRow.run(
        newId("irow"),
        actor.orgId,
        id,
        index + 1,
        JSON.stringify(cells),
        JSON.stringify(mappingComplete(detected) ? [] : ["Column mapping required before validation"]),
        now,
      );
    }
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: reused ? "import.reuploaded" : "import.uploaded",
      entityType: "statement_import",
      entityId: id,
      summary: `Statement "${filename}" ${reused ? "re-uploaded" : "uploaded"} (${dataRows.length} rows)`,
      metadata: { sha256, rows: dataRows.length, delimiter: parsed.delimiter, reused },
    });
    const needsMapping = !mappingComplete(detected);
    if (!needsMapping) {
      await rebuildRows(db, actor, id, detected, meta);
    }
    return {
      importId: id,
      needsMapping,
      headers,
      mapping: detected,
      missing: mappingErrors(detected, headers.length),
      rowCount: dataRows.length,
    };
  });
}

async function rebuildRows(
  db: Db,
  actor: ServiceActor,
  importId: string,
  mapping: ImportColumnMapping,
  meta: ImportMeta,
): Promise<{ valid: number; invalid: number; duplicate: number; sampleErrors: string[] }> {
  const importRow = await db.prepare("SELECT * FROM statement_imports WHERE id = ? AND org_id = ?").get(importId, actor.orgId) as
    | { id: string; status: string; filename: string }
    | undefined;
  if (!importRow) throw notFound("Import");
  if (importRow.status === "confirmed") throw new AppError("invalid_transition", 409, "Import is already confirmed");
  const org = await db.prepare("SELECT base_currency FROM organizations WHERE id = ?").get(actor.orgId) as { base_currency: string };
  const rows = await db.prepare("SELECT id, row_number, raw_json FROM import_rows WHERE import_id = ? ORDER BY row_number").all(importId) as ImportRowRaw[];

  const dateValues = rows.map((r) => {
    const cells = JSON.parse(r.raw_json) as string[];
    return cells[mapping.date] ?? "";
  });
  const fallback = inferDateFormat(dateValues, org.base_currency);
  const effectiveFormat = mapping.dateFormat === "auto" ? fallback : mapping.dateFormat;
  const existing = new Set(
    (
      await db.prepare("SELECT fingerprint FROM statement_transactions WHERE org_id = ?").all(actor.orgId) as Array<{ fingerprint: string }>
    ).map((r) => r.fingerprint),
  );
  const seen = new Set<string>();
  const update = db.prepare(
    `UPDATE import_rows SET parsed_json = ?, errors_json = ?, status = ?, fingerprint = ? WHERE id = ?`,
  );
  let valid = 0;
  let invalid = 0;
  let duplicate = 0;
  const sampleErrors: string[] = [];

  for (const row of rows) {
    const cells = JSON.parse(row.raw_json) as string[];
    const errors: string[] = [];
    let parsedRow: Record<string, unknown> | null = null;
    let fingerprint: string | null = null;
    try {
      const dateRaw = cells[mapping.date] ?? "";
      const descriptionRaw = cells[mapping.description] ?? "";
      const description = descriptionRaw.trim().replace(/\s+/g, " ");
      if (!description) errors.push("Description is empty");
      if (description.length > 500) errors.push("Description is longer than 500 characters");
      const date = parseStatementDate(dateRaw, effectiveFormat, fallback);
      let amount: number;
      const currencyRaw = mapping.currency >= 0 ? (cells[mapping.currency] ?? "").trim().toUpperCase() : "";
      const currency = currencyRaw || org.base_currency;
      if (currency !== org.base_currency) {
        errors.push(`Currency ${currency} differs from the organization currency ${org.base_currency}`);
      }
      if (mapping.amount >= 0) {
        amount = parseBankAmount(cells[mapping.amount] ?? "", org.base_currency);
      } else {
        const debitRaw = (cells[mapping.debit] ?? "").trim();
        const creditRaw = (cells[mapping.credit] ?? "").trim();
        if (debitRaw && creditRaw) {
          throw new StatementValueError("Both debit and credit are populated");
        }
        if (!debitRaw && !creditRaw) throw new StatementValueError("No debit or credit amount");
        if (debitRaw) amount = -Math.abs(parseBankAmount(debitRaw, org.base_currency));
        else amount = Math.abs(parseBankAmount(creditRaw, org.base_currency));
      }
      const reference = mapping.reference >= 0 ? (cells[mapping.reference] ?? "").trim().slice(0, 200) : "";
      const counterparty =
        mapping.counterparty >= 0 ? (cells[mapping.counterparty] ?? "").trim().slice(0, 200) : "";
      if (errors.length === 0) {
        fingerprint = fingerprintOf({ date, amount, reference: reference || null, description });
        parsedRow = {
          date,
          description,
          amountMinor: amount,
          currency,
          reference: reference || null,
          counterparty: counterparty || null,
          fingerprint,
        };
      }
    } catch (err) {
      const message = err instanceof StatementValueError ? err.message : "Row could not be parsed";
      errors.push(message);
    }

    let status: "valid" | "invalid" | "duplicate";
    if (errors.length > 0) {
      status = "invalid";
      invalid += 1;
      if (sampleErrors.length < 5) sampleErrors.push(`Row ${row.row_number}: ${errors.join("; ")}`);
    } else if (fingerprint && (existing.has(fingerprint) || seen.has(fingerprint))) {
      status = "duplicate";
      duplicate += 1;
      if (sampleErrors.length < 5) sampleErrors.push(`Row ${row.row_number}: matches an existing transaction`);
    } else {
      status = "valid";
      valid += 1;
      if (fingerprint) seen.add(fingerprint);
    }
    await update.run(
      parsedRow ? JSON.stringify(parsedRow) : null,
      JSON.stringify(errors),
      status,
      fingerprint,
      row.id,
    );
  }

  const nextMeta: ImportMeta = { ...meta, mapping, resolvedDateFormat: effectiveFormat };
  await db.prepare(`UPDATE statement_imports SET status = 'preview_ready', valid_count = ?, invalid_count = ?,
    duplicate_count = ?, row_count = ?, mapping_json = ?, error_message = NULL WHERE id = ?`).run(valid, invalid, duplicate, rows.length, JSON.stringify(nextMeta), importId);
  return { valid, invalid, duplicate, sampleErrors };
}

export async function remapImport(
  actor: ServiceActor,
  importId: string,
  mapping: ImportColumnMapping,
) {
  requireCapability(actor, "imports:write");
  return await transaction(async (db) => {
    const importRow = await db.prepare("SELECT * FROM statement_imports WHERE id = ? AND org_id = ?").get(importId, actor.orgId) as { id: string; status: string; mapping_json: string } | undefined;
    if (!importRow) throw notFound("Import");
    if (importRow.status === "confirmed") throw new AppError("invalid_transition", 409, "Import is already confirmed");
    if (importRow.status !== "uploaded" && importRow.status !== "preview_ready") {
      throw new AppError("invalid_transition", 409, "Only an unconfirmed upload can be remapped");
    }
    const meta = readMeta(importRow.mapping_json);
    const errors = mappingErrors(mapping, meta.headers.length);
    if (errors.length) throw validation(errors.join(". "), { errors });
    if (!Number.isInteger(mapping.date) || !Number.isInteger(mapping.description)) {
      throw validation("Invalid mapping");
    }
    const result = await rebuildRows(db, actor, importId, mapping, meta);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "import.remapped",
      entityType: "statement_import",
      entityId: importId,
      summary: `Import columns remapped (${result.valid} valid, ${result.invalid} invalid, ${result.duplicate} duplicate)`,
      metadata: { mapping },
    });
    return result;
  });
}

export async function confirmImport(
  actor: ServiceActor,
  importId: string,
  options: { skipInvalid?: boolean } = {},
) {
  requireCapability(actor, "imports:write");
  return await transaction(async (db) => {
    const importRow = await db.prepare("SELECT * FROM statement_imports WHERE id = ? AND org_id = ?").get(importId, actor.orgId) as
      | {
          id: string;
          status: string;
          filename: string;
          invalid_count: number;
          duplicate_count: number;
          valid_count: number;
        }
      | undefined;
    if (!importRow) throw notFound("Import");
    if (importRow.status !== "preview_ready") {
      throw new AppError(
        "invalid_transition",
        409,
        importRow.status === "confirmed" ? "Import is already confirmed" : "Import is not ready to confirm",
      );
    }
    if (importRow.invalid_count > 0 && !options.skipInvalid) {
      const sample = await db.prepare(`SELECT row_number, errors_json FROM import_rows WHERE import_id = ? AND status = 'invalid'
       ORDER BY row_number LIMIT 5`).all(importId) as Array<{ row_number: number; errors_json: string }>;
      throw new AppError(
        "validation_error",
        422,
        `${importRow.invalid_count} row(s) failed validation. Fix the mapping or confirm with "skip invalid rows".`,
        {
          invalidCount: importRow.invalid_count,
          samples: sample.map((s) => ({ row: s.row_number, errors: JSON.parse(s.errors_json) })),
        },
      );
    }
    const rows = await db.prepare(`SELECT id, row_number, parsed_json, fingerprint FROM import_rows
     WHERE import_id = ? AND status = 'valid' ORDER BY row_number`).all(importId) as Array<{ id: string; row_number: number; parsed_json: string; fingerprint: string }>;
    if (rows.length === 0) throw new AppError("conflict", 409, "There are no valid rows to import");

    const previewDuplicates = importRow.duplicate_count;
    const now = nowIso();
    const existing = new Set(
      (
        await db.prepare("SELECT fingerprint FROM statement_transactions WHERE org_id = ?").all(actor.orgId) as Array<{
          fingerprint: string;
        }>
      ).map((r) => r.fingerprint),
    );
    let imported = 0;
    let newDuplicates = 0;
    const markDuplicate = db.prepare(
      "UPDATE import_rows SET status = 'duplicate', errors_json = ? WHERE id = ?",
    );
    const insertTxn = db.prepare(
      `INSERT INTO statement_transactions
        (id, org_id, import_id, row_number, txn_date, description, amount_minor, currency,
         external_ref, counterparty, fingerprint, status, raw_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched', ?, ?)`,
    );
    for (const row of rows) {
      const parsed = JSON.parse(row.parsed_json) as {
        date: string;
        description: string;
        amountMinor: number;
        currency: string;
        reference: string | null;
        counterparty: string | null;
      };
      if (existing.has(row.fingerprint)) {
        newDuplicates += 1;
        await markDuplicate.run(JSON.stringify(["Matches a transaction imported by another file"]), row.id);
        continue;
      }
      await insertTxn.run(
        newId("stx"),
        actor.orgId,
        importId,
        row.row_number,
        parsed.date,
        parsed.description,
        parsed.amountMinor,
        parsed.currency,
        parsed.reference,
        parsed.counterparty,
        row.fingerprint,
        row.parsed_json,
        now,
      );
      imported += 1;
    }

    const totalDuplicates = previewDuplicates + newDuplicates;
    const exceptionIds: string[] = [];
    if (totalDuplicates > 0) {
      exceptionIds.push(
        await createExceptionRecord(db, actor, {
          type: "duplicate_candidate",
          severity: "medium",
          title: `${totalDuplicates} duplicate transaction(s) skipped in ${importRow.filename}`,
          description:
            "Rows matching previously imported transactions were not imported. Review the statement transactions and confirm nothing is missing.",
          subjectType: "statement_import",
          subjectId: importId,
        }),
      );
    }
    if (importRow.invalid_count > 0) {
      exceptionIds.push(
        await createExceptionRecord(db, actor, {
          type: "import_validation",
          severity: "low",
          title: `${importRow.invalid_count} invalid row(s) skipped in ${importRow.filename}`,
          description:
            "The import was confirmed with skip-invalid enabled. Invalid rows were not imported and remain visible on the import report.",
          subjectType: "statement_import",
          subjectId: importId,
        }),
      );
    }

    await db.prepare(`UPDATE statement_imports SET status = 'confirmed', imported_count = ?, duplicate_count = ?,
      confirmed_at = ?, confirmed_by = ?, valid_count = valid_count - ? WHERE id = ?`).run(imported, totalDuplicates, now, actor.userId, newDuplicates, importId);

    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "import.confirmed",
      entityType: "statement_import",
      entityId: importId,
      summary: `Import "${importRow.filename}" confirmed: ${imported} transaction(s) imported`,
      metadata: {
        imported,
        duplicates: totalDuplicates,
        skippedInvalid: options.skipInvalid ? importRow.invalid_count : 0,
      },
    });
    await emitEvent(db, actor.orgId, {
      type: "import.confirmed",
      aggregateType: "statement_import",
      aggregateId: importId,
      dedupeKey: `import.confirmed:${importId}`,
      payload: { importId, imported, duplicates: totalDuplicates },
    });

    return {
      imported,
      skippedInvalid: options.skipInvalid ? importRow.invalid_count : 0,
      duplicates: totalDuplicates,
      exceptionIds,
    };
  });
}

export async function cancelImport(actor: ServiceActor, importId: string) {
  requireCapability(actor, "imports:write");
  await transaction(async (db) => {
    const importRow = await db.prepare("SELECT status FROM statement_imports WHERE id = ? AND org_id = ?").get(importId, actor.orgId) as { status: string } | undefined;
    if (!importRow) throw notFound("Import");
    if (importRow.status === "confirmed") {
      throw new AppError("invalid_transition", 409, "Confirmed imports cannot be cancelled");
    }
    await db.prepare("UPDATE statement_imports SET status = 'cancelled' WHERE id = ?").run(importId);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "import.cancelled",
      entityType: "statement_import",
      entityId: importId,
      summary: "Import cancelled before confirmation",
    });
  });
}

export interface ImportListRow {
  id: string;
  filename: string;
  status: string;
  size_bytes: number;
  row_count: number;
  valid_count: number;
  invalid_count: number;
  duplicate_count: number;
  imported_count: number;
  created_at: string;
  confirmed_at: string | null;
  created_by_name: string;
}

export async function listImports(
  actor: ServiceActor,
  query: { status?: string; q?: string; page: number; pageSize: number },
) {
  const db = getDb();
  const conditions = ["i.org_id = ?"];
  const params: unknown[] = [actor.orgId];
  if (query.status) {
    conditions.push("i.status = ?");
    params.push(query.status);
  }
  if (query.q) {
    conditions.push("i.filename LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(query.q)}%`);
  }
  const where = conditions.join(" AND ");
  const total = (
    await db.prepare(`SELECT COUNT(*) AS c FROM statement_imports i WHERE ${where}`).get(...params) as { c: number }
  ).c;
  const rows = await db.prepare(`SELECT i.*, u.name AS created_by_name FROM statement_imports i
   JOIN users u ON u.id = i.created_by
   WHERE ${where} ORDER BY i.created_at DESC LIMIT ? OFFSET ?`).all(...params, query.pageSize, (query.page - 1) * query.pageSize) as ImportListRow[];
  return { rows, total };
}

export async function getImport(actor: ServiceActor, importId: string) {
  const db = getDb();
  const importRow = await db.prepare(`SELECT i.*, u.name AS created_by_name FROM statement_imports i
   JOIN users u ON u.id = i.created_by WHERE i.id = ? AND i.org_id = ?`).get(importId, actor.orgId) as
    | {
        id: string;
        filename: string;
        status: string;
        size_bytes: number;
        row_count: number;
        valid_count: number;
        invalid_count: number;
        duplicate_count: number;
        imported_count: number;
        mapping_json: string;
        error_message: string | null;
        created_at: string;
        confirmed_at: string | null;
        created_by_name: string;
        sha256: string;
      }
    | undefined;
  if (!importRow) throw notFound("Import");
  const meta = readMeta(importRow.mapping_json);
  const rows = await db.prepare(`SELECT id, row_number, raw_json, parsed_json, errors_json, status, fingerprint
   FROM import_rows WHERE import_id = ? ORDER BY row_number LIMIT 200`).all(importId) as Array<{
    id: string;
    row_number: number;
    raw_json: string;
    parsed_json: string | null;
    errors_json: string | null;
    status: "valid" | "invalid" | "duplicate";
    fingerprint: string | null;
  }>;
  const rowViews: ImportRowView[] = rows.map((r) => ({
    id: r.id,
    row_number: r.row_number,
    cells: JSON.parse(r.raw_json),
    parsed: r.parsed_json ? JSON.parse(r.parsed_json) : null,
    errors: r.errors_json ? JSON.parse(r.errors_json) : [],
    status: r.status,
    fingerprint: r.fingerprint,
  }));
  const txnCounts = await db.prepare("SELECT status, COUNT(*) AS c FROM statement_transactions WHERE import_id = ? GROUP BY status").all(importId) as Array<{ status: string; c: number }>;
  const statementCount = await db.prepare("SELECT COUNT(*) AS c FROM statement_transactions WHERE import_id = ?").get(importId) as { c: number };
  return {
    import: importRow,
    meta,
    rows: rowViews,
    txnCounts,
    statementCount: statementCount.c,
  };
}

export function importSampleTemplates(): Array<{ name: string; description: string }> {
  return [
    { name: "Single amount column", description: "date, description, amount, reference" },
    { name: "Debit / credit columns", description: "date, description, debit, credit, reference" },
  ];
}

export async function markImportFailed(importId: string, orgId: string, message: string) {
  const db = getDb();
  await db.prepare("UPDATE statement_imports SET status = 'failed', error_message = ? WHERE id = ? AND org_id = ?").run(message.slice(0, 500),
  importId,
  orgId,);
}
