"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { apiRequest, describeError } from "@/lib/client";
import { formatMinor, minorToDecimalString, parseMoney } from "@/lib/money";
import { formatDate } from "@/lib/format";
import { ActionButton } from "@/components/ActionButton";
import { ApiForm } from "@/components/ApiForm";

interface Candidate {
  paymentId: string;
  score: number;
  paymentAmountMinor: number;
  availableMinor: number;
  amountDifferenceMinor: number;
  dateDifferenceDays: number;
  customerName: string | null;
  reference: string | null;
  method: string;
  source: string;
  receivedAt: string;
  reasons: Array<{ code: string; label: string; weight: number }>;
  exactAmount: boolean;
  referenceExact: boolean;
  duplicateSuspicion: boolean;
  autoEligible: boolean;
}
interface SplitSuggestion {
  matches: Array<{ paymentId: string; amountMinor: number; reference: string | null; customerName: string | null }>;
  score: number;
  reasons: Array<{ code: string; label: string; weight: number }>;
}
interface ConfirmedInfo {
  attemptId: string;
  score: number;
  matchType: string;
  matches: Array<{ paymentId: string; amountMinor: number }>;
  confirmedAt: string;
}
interface CandidateSet {
  transaction: {
    id: string;
    txn_date: string;
    description: string;
    amount_minor: number;
    currency: string;
    external_ref: string | null;
    counterparty: string | null;
    status: string;
    import_filename?: string;
  };
  candidates: Candidate[];
  splits: SplitSuggestion[];
  duplicateTransactions: Array<{ id: string; txn_date: string; description: string; amount_minor: number; status: string }>;
  confirmed: ConfirmedInfo | null;
  settings: { dateToleranceDays: number; autoReconcileEnabled: boolean; autoReconcileMinScore: number };
  autoEligibleCandidateId: string | null;
}

interface SearchPayment {
  id: string;
  amount_minor: number;
  unallocated_minor: number;
  currency: string;
  reference: string | null;
  received_at: string;
  customer_name: string | null;
  status: string;
}

export function ReconcilePanel({ data, canWrite }: { data: CandidateSet; canWrite: boolean }) {
  const router = useRouter();
  const txn = data.transaction;
  const currency = txn.currency;
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [ackDuplicate, setAckDuplicate] = useState(false);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<SearchPayment[] | null>(null);
  const [searching, setSearching] = useState(false);

  const selectedMinor = useMemo(() => {
    let total = 0;
    for (const value of Object.values(selected)) {
      try {
        total += parseMoney(value || "0", currency);
      } catch {
        return null;
      }
    }
    return total;
  }, [selected, currency]);

  const remaining = selectedMinor === null ? null : txn.amount_minor - selectedMinor;
  const exact = selectedMinor === txn.amount_minor;

  function toggle(candidate: Candidate) {
    setSelected((current) => {
      if (current[candidate.paymentId] !== undefined) {
        const next = { ...current };
        delete next[candidate.paymentId];
        return next;
      }
      const used = Object.entries(current).reduce((acc, [id, value]) => {
        if (id === candidate.paymentId) return acc;
        try {
          return acc + parseMoney(value || "0", currency);
        } catch {
          return acc;
        }
      }, 0);
      const target = Math.max(0, txn.amount_minor - used);
      const amount = Math.min(candidate.availableMinor, target || candidate.availableMinor);
      return { ...current, [candidate.paymentId]: minorToDecimalString(amount, currency) };
    });
  }

  async function confirm(matches: Array<{ paymentId: string; amountMinor: number }>) {
    setPending(true);
    setErrors([]);
    try {
      await apiRequest("/api/v1/reconciliation/confirm", {
        method: "POST",
        body: {
          statementTransactionId: txn.id,
          matches: matches.map((m) => ({ paymentId: m.paymentId, amount: minorToDecimalString(m.amountMinor, currency) })),
          acknowledgeDuplicate: ackDuplicate,
        },
      });
      setSelected({});
      setAckDuplicate(false);
      router.refresh();
    } catch (err) {
      setErrors(describeError(err));
    } finally {
      setPending(false);
    }
  }

  async function searchPayments() {
    if (!searchQ.trim()) return;
    setSearching(true);
    setErrors([]);
    try {
      const result = await apiRequest<SearchPayment[]>(
        `/api/v1/payments?q=${encodeURIComponent(searchQ.trim())}&pageSize=10`,
      );
      setSearchResults(result);
    } catch (err) {
      setErrors(describeError(err));
    } finally {
      setSearching(false);
    }
  }

  function addManual(payment: SearchPayment) {
    const used = Object.entries(selected).reduce((acc, [id, value]) => {
      if (id === payment.id) return acc;
      try {
        return acc + parseMoney(value || "0", currency);
      } catch {
        return acc;
      }
    }, 0);
    const target = Math.max(0, txn.amount_minor - used);
    const amount = Math.min(payment.amount_minor, target || payment.amount_minor);
    setSelected((current) => ({ ...current, [payment.id]: minorToDecimalString(amount, currency) }));
  }

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <div>
            <div className="panel-note">Statement transaction</div>
            <h2 className="panel-title" style={{ marginTop: 3 }}>{txn.description}</h2>
          </div>
          <div className="txn-amount positive" style={{ fontSize: 22 }}>
            {formatMinor(txn.amount_minor, currency)} <span className="tiny faint">{currency}</span>
          </div>
        </div>
        <div className="panel-body">
          <div className="row" style={{ gap: 16 }}>
            <span className="small"><span className="faint">Date</span> {formatDate(txn.txn_date)}</span>
            <span className="small"><span className="faint">Reference</span> {txn.external_ref ?? "—"}</span>
            <span className="small"><span className="faint">Counterparty</span> {txn.counterparty ?? "—"}</span>
            <span className="small"><span className="faint">Import</span> {txn.import_filename ?? "—"}</span>
            <span className="small"><span className="faint">Status</span> {txn.status}</span>
          </div>
          {data.duplicateTransactions.length > 0 ? (
            <div className="alert alert-warning" style={{ marginTop: 12 }}>
              <div>
                <div className="alert-title">Possible duplicate transaction</div>
                {data.duplicateTransactions.length} other statement transaction(s) share the same fingerprint
                (date, amount, reference and description). Review before matching.
              </div>
            </div>
          ) : null}
          {txn.amount_minor <= 0 ? (
            <div className="callout info" style={{ marginTop: 12 }}>
              Outflows are not matched against payments. Review the item and create an exception if it requires
              investigation.
            </div>
          ) : null}
        </div>
      </section>

      {data.confirmed ? (
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">Reconciled</h2>
            <span className={`badge ${data.confirmed.matchType === "split" ? "badge-blue" : "badge-green"}`}>
              {data.confirmed.matchType} match · score {data.confirmed.score}
            </span>
          </div>
          <div className="panel-body">
            <p className="small muted">
              Confirmed {formatDate(data.confirmed.confirmedAt)}. Matching is an operational assertion; the ledger was
              not modified.
            </p>
            <div className="table-wrap" style={{ marginTop: 10 }}>
              <table className="data">
                <thead><tr><th>Payment</th><th className="num">Matched amount</th></tr></thead>
                <tbody>
                  {data.confirmed.matches.map((match) => (
                    <tr key={match.paymentId}>
                      <td><Link href={`/payments/${match.paymentId}`} className="mono">{match.paymentId}</Link></td>
                      <td className="num">{formatMinor(match.amountMinor, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {canWrite ? (
              <>
                <div className="divider" />
                <h3 className="form-section-label">Undo reconciliation</h3>
                <ApiForm
                  endpoint="/api/v1/reconciliation/unreconcile"
                  submitLabel="Undo reconciliation"
                  submitVariant="danger"
                  confirmMessage="Undo this confirmed reconciliation? The statement transaction returns to the queue."
                  successMessage="Reconciliation undone."
                  extra={{ attemptId: data.confirmed.attemptId }}
                >
                  <div className="field">
                    <label htmlFor="unreconcile-reason">Reason</label>
                    <textarea id="unreconcile-reason" name="reason" required minLength={3} placeholder="Why is this match being undone?" />
                  </div>
                </ApiForm>
              </>
            ) : null}
          </div>
        </section>
      ) : (
        <>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Candidate payments</h2>
                <div className="panel-note">
                  Scored from amount, date (±{data.settings.dateToleranceDays} days), reference and customer evidence
                </div>
              </div>
              <span className="tag">{data.candidates.length > 0 ? `top ${data.candidates.length}` : "no matches"}</span>
            </div>
            <div className="panel-body">
              {errors.length > 0 ? (
                <div className="alert alert-error" role="alert" style={{ marginBottom: 10 }}>
                  <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
                </div>
              ) : null}
              {data.candidates.length === 0 ? (
                <div className="empty" style={{ padding: "26px 16px" }}>
                  <div className="empty-title">No candidate above the threshold</div>
                  <p className="empty-text">
                    Record the inflow as a payment, search for a payment manually, or open an exception for review.
                  </p>
                  {canWrite && txn.amount_minor > 0 ? (
                    <div style={{ marginTop: 12 }}>
                      <ActionButton
                        endpoint="/api/v1/reconciliation/record-payment"
                        body={{ statementTransactionId: txn.id }}
                        label="Record as payment"
                        variant="primary"
                        confirmMessage="Create a payment from this statement transaction and reconcile it immediately?"
                        doneMessage="Payment recorded and reconciled."
                      />
                    </div>
                  ) : null}
                </div>
              ) : (
                data.candidates.map((candidate) => {
                  const checked = selected[candidate.paymentId] !== undefined;
                  return (
                    <div className={`candidate ${checked ? "selected" : ""}`} key={candidate.paymentId}>
                      <div className="candidate-head">
                        <label className="checkbox" style={{ alignItems: "flex-start" }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggle(candidate)}
                            aria-label={`Select payment ${candidate.reference ?? candidate.paymentId}`}
                          />
                          <span>
                            <span className="cell-title" style={{ display: "block" }}>
                              <Link href={`/payments/${candidate.paymentId}`} onClick={(e) => e.stopPropagation()}>
                                {candidate.customerName ?? "Unassigned customer"}
                              </Link>
                            </span>
                            <span className="cell-sub" style={{ display: "block" }}>
                              {candidate.reference ?? candidate.paymentId.slice(-8)} ·{" "}
                              {formatDate(candidate.receivedAt)} · {candidate.method.replace(/_/g, " ")} ·{" "}
                              available {formatMinor(candidate.availableMinor, currency)} {currency}
                            </span>
                          </span>
                        </label>
                        <div className="score" aria-label={`Score ${candidate.score} of 100`}>
                          {candidate.score}
                          <small>score</small>
                        </div>
                      </div>
                      <div className="score-track"><span style={{ width: `${candidate.score}%` }} /></div>
                      <ul className="reasons">
                        {candidate.reasons.map((reason) => (
                          <li key={reason.code}>
                            {reason.label}
                            <span className="reason-weight">{reason.weight > 0 ? `+${reason.weight}` : reason.weight}</span>
                          </li>
                        ))}
                      </ul>
                      <div className="row" style={{ marginTop: 8 }}>
                        {candidate.autoEligible ? <span className="badge badge-blue">auto-eligible</span> : null}
                        {candidate.exactAmount ? <span className="badge badge-green">exact amount</span> : null}
                        {candidate.duplicateSuspicion ? <span className="badge badge-red">duplicate risk</span> : null}
                        {!checked ? (
                          <button type="button" className="btn btn-sm" onClick={() => toggle(candidate)}>
                            Select
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}

              {data.duplicateTransactions.length > 0 ? (
                <label className="checkbox" style={{ marginTop: 12 }}>
                  <input type="checkbox" checked={ackDuplicate} onChange={(e) => setAckDuplicate(e.target.checked)} />
                  <span>
                    I reviewed the duplicate-fingerprint warning and confirm this is a separate reconciliation.
                  </span>
                </label>
              ) : null}
              {selectedMinor !== null && Object.keys(selected).length > 0 ? (
                <>
                  <div className="divider" />
                  <h3 className="form-section-label">Selected match</h3>
                  {Object.entries(selected).map(([paymentId, amount]) => (
                    <div className="row" key={paymentId} style={{ marginBottom: 8 }}>
                      <span className="mono small" style={{ flex: 1 }}>{paymentId}</span>
                      <label className="visually-hidden" htmlFor={`amt-${paymentId}`}>Match amount</label>
                      <input
                        id={`amt-${paymentId}`}
                        className="input"
                        style={{ width: 140 }}
                        inputMode="decimal"
                        value={amount}
                        onChange={(e) => setSelected((current) => ({ ...current, [paymentId]: e.target.value }))}
                      />
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => toggle({ paymentId } as Candidate)}>
                        Remove
                      </button>
                    </div>
                  ))}
                  <div className="spread" style={{ marginTop: 8 }}>
                    <span className="small muted">
                      Allocated {selectedMinor === null ? "—" : formatMinor(selectedMinor, currency)} of{" "}
                      {formatMinor(txn.amount_minor, currency)}
                    </span>
                    <span className={`badge ${exact ? "badge-green" : "badge-amber"}`}>
                      {exact ? "sums exactly" : `remaining ${formatMinor(remaining ?? 0, currency)}`}
                    </span>
                  </div>
                  {canWrite ? (
                    <div className="form-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={pending || !exact || selectedMinor === null}
                        onClick={() =>
                          confirm(
                            Object.entries(selected).map(([paymentId, amount]) => ({
                              paymentId,
                              amountMinor: parseMoney(amount || "0", currency),
                            })),
                          )
                        }
                      >
                        {pending ? "Confirming…" : "Confirm reconciliation"}
                      </button>
                      <span className="hint">Human confirmation is required; a score is never proof.</span>
                    </div>
                  ) : null}
                </>
              ) : null}

              {data.splits.length > 0 ? (
                <>
                  <div className="divider" />
                  <h3 className="form-section-label">Split suggestions</h3>
                  {data.splits.map((split, index) => (
                    <div className="candidate" key={index}>
                      <div className="candidate-head">
                        <div>
                          <span className="cell-title">Split across {split.matches.length} payments</span>
                          <div className="cell-sub">
                            {split.matches.map((m) => `${m.reference ?? m.paymentId.slice(-6)} · ${formatMinor(m.amountMinor, currency)}`).join(" + ")}
                          </div>
                        </div>
                        <div className="score">{split.score}<small>score</small></div>
                      </div>
                      <ul className="reasons">
                        {split.reasons.map((reason) => (
                          <li key={reason.code}>{reason.label}<span className="reason-weight">+{reason.weight}</span></li>
                        ))}
                      </ul>
                      {canWrite ? (
                        <div className="form-actions" style={{ marginTop: 8 }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={pending}
                            onClick={() => {
                              if (!window.confirm("Confirm this split reconciliation?")) return;
                              void confirm(split.matches.map((m) => ({ paymentId: m.paymentId, amountMinor: m.amountMinor })));
                            }}
                          >
                            Confirm split
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </>
              ) : null}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head"><h2 className="panel-title">Manual controls</h2></div>
            <div className="panel-body">
              <details>
                <summary className="small strong" style={{ cursor: "pointer" }}>Search payments manually</summary>
                <div className="row" style={{ marginTop: 10 }}>
                  <label className="visually-hidden" htmlFor="payment-search">Search payments</label>
                  <input
                    id="payment-search"
                    className="input"
                    style={{ flex: 1 }}
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    placeholder="Reference, external id or customer"
                  />
                  <button type="button" className="btn btn-sm" onClick={searchPayments} disabled={searching}>
                    {searching ? "Searching…" : "Search"}
                  </button>
                </div>
                {searchResults ? (
                  searchResults.length === 0 ? (
                    <p className="small faint" style={{ marginTop: 8 }}>No payments matched.</p>
                  ) : (
                    <div className="table-wrap" style={{ marginTop: 10 }}>
                      <table className="data">
                        <thead><tr><th>Payment</th><th className="num">Unapplied</th><th /></tr></thead>
                        <tbody>
                          {searchResults.map((payment) => (
                            <tr key={payment.id}>
                              <td>
                                <Link href={`/payments/${payment.id}`} className="mono">{payment.reference ?? payment.id.slice(-8)}</Link>
                                <div className="cell-sub">{payment.customer_name ?? "Unassigned"} · {formatDate(payment.received_at)}</div>
                              </td>
                              <td className="num">{formatMinor(payment.unallocated_minor, payment.currency)}</td>
                              <td className="actions">
                                <button type="button" className="btn btn-sm" onClick={() => addManual(payment)}>Select</button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                ) : null}
              </details>

              {canWrite && txn.amount_minor > 0 ? (
                <>
                  <div className="divider" />
                  <ActionButton
                    endpoint="/api/v1/reconciliation/record-payment"
                    body={{ statementTransactionId: txn.id }}
                    label="Record inflow as payment"
                    confirmMessage="Create a payment from this statement transaction and reconcile it immediately?"
                    doneMessage="Payment recorded and reconciled."
                  />
                  <span className="hint" style={{ marginLeft: 8 }}>
                    Use when no payment record exists (statement is the source of truth).
                  </span>
                </>
              ) : null}

              {canWrite ? (
                <>
                  <div className="divider" />
                  <details>
                    <summary className="small strong" style={{ cursor: "pointer" }}>Reject the suggested match</summary>
                    <div style={{ marginTop: 10 }}>
                      <ApiForm
                        endpoint="/api/v1/reconciliation/reject"
                        submitLabel="Record rejection"
                        successMessage="Suggestion rejected."
                        extra={{ statementTransactionId: txn.id, score: data.candidates[0]?.score ?? 0 }}
                      >
                        <div className="field">
                          <label htmlFor="reject-notes">Why is the suggestion not acceptable?</label>
                          <textarea id="reject-notes" name="notes" required minLength={3} />
                        </div>
                      </ApiForm>
                    </div>
                  </details>
                </>
              ) : null}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

