/** Minimal RFC-4180 CSV reader used by the statement import pipeline. */

export class CsvError extends Error {}

export function detectDelimiter(text: string): string {
  const candidates = [",", ";", "\t", "|"];
  const sample = text.split(/\r?\n/).slice(0, 5).join("\n");
  let best = ",";
  let bestCount = -1;
  for (const candidate of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < sample.length; i += 1) {
      const ch = sample[i];
      if (ch === '"') {
        if (inQuotes && sample[i + 1] === '"') i += 1;
        else inQuotes = !inQuotes;
      } else if (ch === candidate && !inQuotes) {
        count += 1;
      }
    }
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

export function parseCsv(text: string, delimiter?: string, maxRows = 5000): {
  delimiter: string;
  rows: string[][];
} {
  const clean = text.replace(/^\ufeff/, "");
  const delim = delimiter ?? detectDelimiter(clean);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    if (row.some((cell) => cell.trim() !== "")) {
      if (rows.length >= maxRows + 1) {
        throw new CsvError(`The file exceeds the maximum of ${maxRows} data rows`);
      }
      rows.push(row);
    }
    row = [];
  };

  while (i < clean.length) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field.trim() === "") {
      inQuotes = true;
      field = "";
      i += 1;
      continue;
    }
    if (ch === delim) {
      pushField();
      i += 1;
      continue;
    }
    if (ch === "\r") {
      if (clean[i + 1] === "\n") i += 1;
      pushRow();
      i += 1;
      continue;
    }
    if (ch === "\n") {
      pushRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (inQuotes) throw new CsvError("Unterminated quoted field in CSV");
  if (field.length > 0 || row.length > 0) pushRow();
  return { delimiter: delim, rows };
}

export interface ImportColumnMapping {
  hasHeader: boolean;
  date: number;
  description: number;
  amount: number;
  debit: number;
  credit: number;
  reference: number;
  counterparty: number;
  currency: number;
  dateFormat: "auto" | "ymd" | "dmy" | "mdy";
}

export const EMPTY_MAPPING: ImportColumnMapping = {
  hasHeader: false,
  date: -1,
  description: -1,
  amount: -1,
  debit: -1,
  credit: -1,
  reference: -1,
  counterparty: -1,
  currency: -1,
  dateFormat: "auto",
};

export const COLUMN_FIELDS = [
  { key: "date", label: "Transaction date", required: true },
  { key: "description", label: "Description", required: true },
  { key: "amount", label: "Amount (single signed column)", required: false },
  { key: "debit", label: "Debit / money out", required: false },
  { key: "credit", label: "Credit / money in", required: false },
  { key: "reference", label: "Reference", required: false },
  { key: "counterparty", label: "Counterparty", required: false },
  { key: "currency", label: "Currency", required: false },
] as const;

const ALIASES: Record<string, string[]> = {
  date: ["date", "transactiondate", "posteddate", "postingdate", "valuedate", "bookingdate", "txndate", "day"],
  description: ["description", "narrative", "details", "detail", "memo", "particulars", "payee"],
  amount: ["amount", "value", "transactionamount", "netamount", "money", "total"],
  debit: ["debit", "withdrawal", "withdrawals", "moneyout", "dr", "paidout", "outflow"],
  credit: ["credit", "deposit", "deposits", "moneyin", "cr", "paidin", "inflow"],
  reference: ["reference", "ref", "transactionid", "transactionref", "externalreference", "chequenumber", "checknumber"],
  counterparty: ["counterparty", "payer", "payee", "merchant", "name", "customer"],
  currency: ["currency", "ccy", "currencycode"],
};

const FIELD_ORDER = [
  "date",
  "description",
  "amount",
  "debit",
  "credit",
  "reference",
  "counterparty",
  "currency",
] as const;

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function detectMapping(headerRow: string[]): ImportColumnMapping {
  const mapping: ImportColumnMapping = { ...EMPTY_MAPPING };
  const normalized = headerRow.map(normalizeHeader);
  const used = new Set<number>();
  let matches = 0;

  for (const field of FIELD_ORDER) {
    const aliases = ALIASES[field];
    let bestIndex = -1;
    let bestScore = 0;
    for (let c = 0; c < normalized.length; c += 1) {
      if (!normalized[c] || used.has(c)) continue;
      let score = 0;
      for (const alias of aliases) {
        if (normalized[c] === alias) score = Math.max(score, 100);
        else if (normalized[c].includes(alias)) score = Math.max(score, 50);
      }
      if (score > bestScore) {
        bestScore = score;
        bestIndex = c;
      }
    }
    if (bestIndex !== -1) {
      (mapping as unknown as Record<string, number>)[field] = bestIndex;
      used.add(bestIndex);
      matches += 1;
    }
  }
  // A header must identify the date and an amount column. Headerless data rows
  // can accidentally match weak aliases (e.g. "refx" contains "ref"), which
  // previously caused data to be mistaken for a header.
  mapping.hasHeader =
    mapping.date !== -1 &&
    (mapping.amount !== -1 || (mapping.debit !== -1 && mapping.credit !== -1));
  if (!mapping.hasHeader) {
    return { ...EMPTY_MAPPING };
  }
  void matches;
  return mapping;
}

export function mappingComplete(mapping: ImportColumnMapping): boolean {
  if (mapping.date < 0 || mapping.description < 0) return false;
  const hasAmount = mapping.amount >= 0;
  const hasDebitCredit = mapping.debit >= 0 && mapping.credit >= 0;
  return hasAmount || hasDebitCredit;
}

export function mappingErrors(mapping: ImportColumnMapping, columnCount: number): string[] {
  const errors: string[] = [];
  if (mapping.date < 0 || mapping.date >= columnCount) errors.push("Map a transaction date column");
  if (mapping.description < 0 || mapping.description >= columnCount) {
    errors.push("Map a description column");
  }
  const hasAmount = mapping.amount >= 0;
  const hasDebitCredit = mapping.debit >= 0 && mapping.credit >= 0;
  if (!hasAmount && !hasDebitCredit) {
    errors.push("Map an amount column, or both debit and credit columns");
  }
  if (hasAmount && (mapping.debit >= 0 || mapping.credit >= 0)) {
    errors.push("Use either a single amount column or debit/credit columns, not both");
  }
  for (const key of ["date", "description", "amount", "debit", "credit", "reference", "counterparty", "currency"] as const) {
    const index = mapping[key];
    if (index >= columnCount) errors.push(`Column index for ${key} is out of range`);
  }
  return errors;
}
