/**
 * Exact money handling.
 *
 * Money is represented as integer minor units (e.g. cents). Binary floating
 * point is never used for storage or arithmetic. Parsing and formatting are
 * string/integer based. Amounts must stay within JavaScript's safe integer
 * range; the application cap is 10^15 minor units (~9 trillion major units),
 * far below Number.MAX_SAFE_INTEGER, leaving headroom for sums.
 */

export const MAX_AMOUNT_MINOR = 1_000_000_000_000_000; // 1e15

export interface CurrencySpec {
  code: string;
  exponent: number;
  name: string;
}

export const CURRENCIES: Record<string, CurrencySpec> = {
  USD: { code: "USD", exponent: 2, name: "US Dollar" },
  EUR: { code: "EUR", exponent: 2, name: "Euro" },
  GBP: { code: "GBP", exponent: 2, name: "Pound Sterling" },
  CAD: { code: "CAD", exponent: 2, name: "Canadian Dollar" },
  AUD: { code: "AUD", exponent: 2, name: "Australian Dollar" },
  CHF: { code: "CHF", exponent: 2, name: "Swiss Franc" },
  JPY: { code: "JPY", exponent: 0, name: "Japanese Yen" },
  KWD: { code: "KWD", exponent: 3, name: "Kuwaiti Dinar" },
  BHD: { code: "BHD", exponent: 3, name: "Bahraini Dinar" },
  NGN: { code: "NGN", exponent: 2, name: "Nigerian Naira" },
  GHS: { code: "GHS", exponent: 2, name: "Ghanaian Cedi" },
  ZAR: { code: "ZAR", exponent: 2, name: "South African Rand" },
  INR: { code: "INR", exponent: 2, name: "Indian Rupee" },
  AED: { code: "AED", exponent: 2, name: "UAE Dirham" },
  SAR: { code: "SAR", exponent: 2, name: "Saudi Riyal" },
  DZD: { code: "DZD", exponent: 2, name: "Algerian Dinar" },
};

export function currencySpec(code: string): CurrencySpec {
  const spec = CURRENCIES[code.toUpperCase()];
  if (!spec) throw new Error(`Unsupported currency: ${code}`);
  return spec;
}

export function isSupportedCurrency(code: string): boolean {
  return Boolean(CURRENCIES[code.toUpperCase()]);
}

export function assertMinor(value: number, label = "amount"): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be an exact integer number of minor units`);
  }
  if (Math.abs(value) > MAX_AMOUNT_MINOR) {
    throw new Error(`${label} exceeds the maximum supported amount`);
  }
  return value;
}

/** Add a list of minor-unit amounts exactly. */
export function sumMinor(values: number[]): number {
  let total = 0;
  for (const v of values) {
    assertMinor(v);
    total += v;
    assertMinor(total, "total");
  }
  return total;
}

/**
 * Parse a human decimal amount ("1,234.50") into minor units.
 * Rejects excess precision rather than rounding silently.
 */
export function parseMoney(input: string, currency: string): number {
  const spec = currencySpec(currency);
  let value = String(input ?? "").trim();
  if (!value) throw new Error("Amount is required");

  let negative = false;
  if (value.startsWith("(") && value.endsWith(")")) {
    negative = true;
    value = value.slice(1, -1).trim();
  }
  value = value.replace(/[\s,\u00a0]/g, "");
  if (/^[+-]/.test(value)) {
    if (value.startsWith("-")) negative = true;
    value = value.slice(1);
  }
  if (!/^\d+(\.\d+)?$/.test(value)) {
    throw new Error(`"${input}" is not a valid money amount`);
  }

  const [wholePart, fracPartRaw = ""] = value.split(".");
  if (fracPartRaw.length > spec.exponent) {
    throw new Error(
      `${spec.code} amounts support at most ${spec.exponent} decimal place(s); received "${input}"`,
    );
  }
  const fracPart = fracPartRaw.padEnd(spec.exponent, "0");
  const digits = `${wholePart}${fracPart}`.replace(/^0+(?=\d)/, "");
  if (digits.length > 16) throw new Error(`"${input}" is too large`);
  const minor = Number(digits);
  assertMinor(minor);
  return negative ? -minor : minor;
}

/** Parse a required positive amount (> 0). */
export function parsePositiveMoney(input: string, currency: string): number {
  const minor = parseMoney(input, currency);
  if (minor <= 0) throw new Error("Amount must be greater than zero");
  return minor;
}

/** Format minor units for display, e.g. 123456 -> "1,234.56". */
export function formatMinor(minor: number, currency = "USD"): string {
  const spec = currencySpec(currency);
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const factor = 10 ** spec.exponent;
  const whole = Math.floor(abs / factor);
  const frac = abs % factor;
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (spec.exponent === 0) return `${sign}${grouped}`;
  return `${sign}${grouped}.${String(frac).padStart(spec.exponent, "0")}`;
}

export function formatMoney(minor: number, currency = "USD"): string {
  return `${formatMinor(minor, currency)} ${currency}`;
}

export function minorToDecimalString(minor: number, currency = "USD"): string {
  const spec = currencySpec(currency);
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const factor = 10 ** spec.exponent;
  const whole = Math.floor(abs / factor);
  const frac = abs % factor;
  if (spec.exponent === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(frac).padStart(spec.exponent, "0")}`;
}

/** Percentage basis points of an amount, rounded half-up, integer-exact. */
export function basisPointsOf(minor: number, bps: number): number {
  if (!Number.isSafeInteger(bps) || bps < 0) throw new Error("Invalid basis points");
  const numerator = minor * bps;
  const result = Math.floor((numerator + 5000) / 10000);
  return assertMinor(result);
}
