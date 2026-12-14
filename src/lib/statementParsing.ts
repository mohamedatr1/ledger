import { parseMoney } from "@/lib/money";

export class StatementValueError extends Error {}

/**
 * Parse the amount formats commonly found in bank CSV exports:
 *   1234.56   1,234.56   -1,234.56   (1,234.56)   1234,56   1.234,56   1 234,56
 * The parser never uses floating point. Ambiguous separators are resolved
 * deterministically and documented in docs/IMPORTS.md.
 */
export function parseBankAmount(raw: string, currency: string): number {
  let value = String(raw ?? "").trim();
  if (!value) throw new StatementValueError("Amount is empty");

  let negative = false;
  if (value.startsWith("(") && value.endsWith(")")) {
    negative = true;
    value = value.slice(1, -1);
  }
  if (value.trim().endsWith("-")) {
    negative = true;
    value = value.trim().slice(0, -1);
  }
  value = value.replace(/[A-Za-z]/g, "").replace(/[^\d.,+\-\s'\u00a0]/g, "");
  value = value.replace(/[\s'\u00a0]/g, "");
  if (value.startsWith("-")) {
    negative = !negative;
    value = value.slice(1);
  } else if (value.startsWith("+")) {
    value = value.slice(1);
  }
  if (value.includes("-")) throw new StatementValueError(`"${raw}" is not a valid amount`);
  if (!/^\d[\d.,]*$/.test(value) && !/^\d$/.test(value)) {
    throw new StatementValueError(`"${raw}" is not a valid amount`);
  }

  const lastComma = value.lastIndexOf(",");
  const lastDot = value.lastIndexOf(".");
  let decimalSep: "." | "," | null = null;
  if (lastComma !== -1 && lastDot !== -1) {
    decimalSep = lastComma > lastDot ? "," : ".";
  } else if (lastComma !== -1) {
    decimalSep = /^\d{1,3}(,\d{3})+$/.test(value) ? null : ",";
  } else if (lastDot !== -1) {
    decimalSep = /^\d{1,3}(\.\d{3}){2,}$/.test(value) ? null : ".";
  }

  let normalized: string;
  if (decimalSep) {
    const parts = value.split(decimalSep);
    const fraction = parts.pop() ?? "";
    const whole = parts.join("").replace(/[.,]/g, "");
    if (!/^\d*$/.test(fraction) || fraction.length === 0) {
      throw new StatementValueError(`"${raw}" is not a valid amount`);
    }
    normalized = `${whole || "0"}.${fraction}`;
  } else {
    normalized = value.replace(/[.,]/g, "");
  }

  let minor: number;
  try {
    minor = parseMoney(normalized, currency);
  } catch (err) {
    throw new StatementValueError(
      `"${raw}" cannot be represented in ${currency}: ${err instanceof Error ? err.message : "invalid amount"}`,
    );
  }
  if (minor === 0) throw new StatementValueError("Amount is zero");
  return negative ? -Math.abs(minor) : minor;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function validDate(y: number, m: number, d: number): string {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
    throw new StatementValueError("Invalid date");
  }
  if (y < 1990 || y > 2100) throw new StatementValueError("Date year is out of range");
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new StatementValueError("Date does not exist");
  }
  return dt.toISOString().slice(0, 10);
}

export type DateFormat = "auto" | "ymd" | "dmy" | "mdy";

/** Decide between day-first and month-first for ambiguous numeric dates. */
export function inferDateFormat(values: string[], currency: string): "ymd" | "dmy" | "mdy" {
  let dmyVotes = 0;
  let mdyVotes = 0;
  let ymdVotes = 0;
  for (const raw of values) {
    const value = raw.trim();
    if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(value) || /^\d{8}$/.test(value)) {
      ymdVotes += 1;
      continue;
    }
    const match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
    if (!match) continue;
    const a = Number(match[1]);
    const b = Number(match[2]);
    if (a > 12) dmyVotes += 1;
    else if (b > 12) mdyVotes += 1;
  }
  if (ymdVotes > 0 && dmyVotes === 0 && mdyVotes === 0) return "ymd";
  if (dmyVotes > mdyVotes) return "dmy";
  if (mdyVotes > dmyVotes) return "mdy";
  return currency === "USD" ? "mdy" : "dmy";
}

export function parseStatementDate(
  raw: string,
  format: DateFormat,
  fallbackFormat: "ymd" | "dmy" | "mdy",
): string {
  const value = String(raw ?? "").trim();
  if (!value) throw new StatementValueError("Date is empty");

  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  if (iso) return validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (compact) return validDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));

  const numeric = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
  if (numeric) {
    const a = Number(numeric[1]);
    const b = Number(numeric[2]);
    const year = Number(numeric[3]);
    const ambiguousDefault = fallbackFormat === "ymd" ? "dmy" : fallbackFormat;
    let order: "dmy" | "mdy";
    if (format === "dmy" || format === "mdy") order = format;
    else if (a > 12) order = "dmy";
    else if (b > 12) order = "mdy";
    else order = ambiguousDefault;
    return order === "dmy" ? validDate(year, b, a) : validDate(year, a, b);
  }

  const named = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(value);
  if (named) {
    const month = MONTHS[named[1].toLowerCase()];
    if (!month) throw new StatementValueError(`Unknown month in "${raw}"`);
    return validDate(Number(named[3]), month, Number(named[2]));
  }
  const named2 = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})$/.exec(value);
  if (named2) {
    const month = MONTHS[named2[2].toLowerCase()];
    if (!month) throw new StatementValueError(`Unknown month in "${raw}"`);
    return validDate(Number(named2[3]), month, Number(named2[1]));
  }

  throw new StatementValueError(`"${raw}" is not a recognised date`);
}

export function normalizeText(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^a-z0-9 ]/g, "")
    .trim();
}
