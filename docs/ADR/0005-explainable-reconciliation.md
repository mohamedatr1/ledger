# ADR 0005 — Explainable matching with human confirmation by default

**Status:** Accepted

## Context

Bank-to-payment matching is probabilistic. Treating a high score as proof causes silent misstatements. Purely manual matching does not scale. The requirement explicitly says a score is not proof.

## Decision

- Generate candidates from bounded, documented evidence: amount, date tolerance, reference, counterparty/name, prior partial matching, duplicate suspicion.
- Return a 0–100 score with per-reason weights and the top candidates; persist the explanation on the confirmed attempt.
- Require an exact sum to the statement amount; support human-confirmed splits.
- Auto-match is disabled by default. When enabled by an organization, only exact-amount, exact-reference, in-tolerance, unambiguous matches above a configurable threshold are auto-confirmed; every auto action is audited.
- One confirmed reconciliation per statement transaction; undo keeps the reversed attempt and clears the statement status.

## Consequences

- Operators see why a suggestion exists and can disagree.
- Scores can still be wrong; the confirmation record and evidence are the defence.
- Split discovery is bounded (same customer, exact sum, max three payments), avoiding combinatorial noise and cost.
- Duplicate statement fingerprints require explicit acknowledgement.
