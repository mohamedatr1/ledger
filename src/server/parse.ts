import { validation } from "@/lib/errors";
import { parseMoney, parsePositiveMoney } from "@/lib/money";

export function toMinor(value: string, currency: string, label = "Amount"): number {
  try {
    return parseMoney(value, currency);
  } catch (err) {
    throw validation(`${label}: ${err instanceof Error ? err.message : "invalid amount"}`);
  }
}

export function toPositiveMinor(value: string, currency: string, label = "Amount"): number {
  try {
    return parsePositiveMoney(value, currency);
  } catch (err) {
    throw validation(`${label}: ${err instanceof Error ? err.message : "invalid amount"}`);
  }
}
