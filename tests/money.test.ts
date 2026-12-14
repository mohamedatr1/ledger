import { describe, expect, it } from "vitest";
import {
  MAX_AMOUNT_MINOR,
  basisPointsOf,
  currencySpec,
  formatMinor,
  formatMoney,
  isSupportedCurrency,
  minorToDecimalString,
  parseMoney,
  parsePositiveMoney,
} from "@/lib/money";

describe("exact money", () => {
  it("parses decimal strings into minor units without floating point", () => {
    expect(parseMoney("1234.56", "USD")).toBe(123_456);
    expect(parseMoney("1,234.56", "USD")).toBe(123_456);
    expect(parseMoney("0.10", "USD")).toBe(10);
    expect(parseMoney("0.20", "USD")).toBe(20);
    expect(parseMoney("0.10", "USD") + parseMoney("0.20", "USD")).toBe(30);
    expect(parseMoney("0.1", "USD") + parseMoney("0.2", "USD")).toBe(30);
    expect(parseMoney("(12.34)", "USD")).toBe(-1234);
    expect(parseMoney("-12.34", "USD")).toBe(-1234);
  });

  it("rejects excess precision instead of rounding silently", () => {
    expect(() => parseMoney("1.005", "USD")).toThrow(/at most 2 decimal/);
    expect(() => parseMoney("10.0001", "USD")).toThrow();
  });

  it("respects currency exponents", () => {
    expect(parseMoney("100", "JPY")).toBe(100);
    expect(() => parseMoney("100.5", "JPY")).toThrow(/at most 0 decimal/);
    expect(parseMoney("1.234", "KWD")).toBe(1234);
    expect(parseMoney("0.001", "KWD")).toBe(1);
  });

  it("rejects malformed and out-of-range amounts", () => {
    expect(() => parseMoney("", "USD")).toThrow();
    expect(() => parseMoney("abc", "USD")).toThrow();
    expect(() => parseMoney("1e3", "USD")).toThrow();
    expect(() => parseMoney("99999999999999999999", "USD")).toThrow();
    expect(() => parseMoney(String(MAX_AMOUNT_MINOR + 1), "JPY")).toThrow(/maximum/);
    expect(() => parsePositiveMoney("0", "USD")).toThrow(/greater than zero/);
  });

  it("formats without binary floating point artefacts", () => {
    expect(formatMinor(123456, "USD")).toBe("1,234.56");
    expect(formatMinor(-5, "USD")).toBe("-0.05");
    expect(formatMinor(100, "JPY")).toBe("100");
    expect(formatMinor(1234, "KWD")).toBe("1.234");
    expect(formatMoney(0, "EUR")).toBe("0.00 EUR");
    expect(formatMinor(100000000, "USD")).toBe("1,000,000.00");
  });

  it("formats minor units for non-two-decimal currency input fields", () => {
    expect(minorToDecimalString(5000, "JPY")).toBe("5000");
    expect(minorToDecimalString(1234, "KWD")).toBe("1.234");
    expect(minorToDecimalString(123456, "USD")).toBe("1234.56");
    expect(minorToDecimalString(-5, "USD")).toBe("-0.05");
  });

  it("supports DZD (Algerian Dinar) and rejects unsupported currencies", () => {
    expect(currencySpec("DZD")).toMatchObject({ code: "DZD", exponent: 2, name: "Algerian Dinar" });
    expect(isSupportedCurrency("dzd")).toBe(true);
    expect(parseMoney("1234.56", "DZD")).toBe(123_456);
    expect(formatMinor(123_456, "DZD")).toBe("1,234.56");
    expect(isSupportedCurrency("XXX")).toBe(false);
    expect(() => currencySpec("XXX")).toThrow(/Unsupported currency/);
    expect(() => parseMoney("1.00", "XXX")).toThrow(/Unsupported currency/);
  });

  it("computes tax in exact basis points with half-up rounding", () => {
    expect(basisPointsOf(189_000, 800)).toBe(15_120);
    expect(basisPointsOf(1, 5000)).toBe(1); // 0.5 rounds up
    expect(basisPointsOf(1, 4999)).toBe(0);
    expect(() => basisPointsOf(100, -1)).toThrow();
  });
});
