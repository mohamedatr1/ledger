# ADR 0002 — Exact integer money, one functional currency

**Status:** Accepted

## Context

Financial correctness requires exact representation and explicit currency precision. Multi-currency accounting introduces FX rates, revaluation, realised/unrealised gains and balancing rules that are not justified by the product scope and are easy to implement incorrectly.

## Decision

- Store all money as `INTEGER` minor units.
- Parse/format through string and integer arithmetic only (`src/lib/money.ts`); no binary floating point.
- Model currency exponents explicitly (USD 2, JPY 0, KWD 3).
- Reject excess precision rather than rounding silently; reject amounts above `1e15` minor units.
- Each organization has one functional currency fixed at creation. Reject documents/events in other currencies with a clear error.
- No FX conversion or revaluation.

## Consequences

- Arithmetic and aggregation are exact within the documented cap.
- Cross-currency customers/entities cannot use one organization; they need separate organizations (or future multi-currency support).
- The API rejects rather than guesses; import rows with a mismatched currency are invalid.
- If multi-currency is added, a deliberate FX design (rate source, dated rates, base-currency balancing, gain/loss accounts, revaluation) must precede code.
