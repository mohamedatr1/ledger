"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest, describeError } from "@/lib/client";

export function NewPaymentForm({
  customers,
  currency,
  today,
  defaultCustomerId,
}: {
  customers: Array<{ id: string; name: string; external_ref: string | null }>;
  currency: string;
  today: string;
  defaultCustomerId?: string;
}) {
  const router = useRouter();
  const [customerId, setCustomerId] = useState(defaultCustomerId ?? "");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("bank_transfer");
  const [receivedAt, setReceivedAt] = useState(today);
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [idempotencyKey] = useState(() =>
    typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `pay-${Date.now()}`,
  );
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  async function submit() {
    setPending(true);
    setErrors([]);
    try {
      const result = await apiRequest<{ paymentId: string }>("/api/v1/payments", {
        method: "POST",
        body: {
          customerId: customerId || null,
          amount,
          method,
          receivedAt,
          reference: reference || null,
          notes: notes || null,
          idempotencyKey,
        },
      });
      router.push(`/payments/${result.paymentId}`);
      router.refresh();
    } catch (err) {
      setErrors(describeError(err));
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      noValidate
    >
      {errors.length > 0 ? (
        <div className="alert alert-error" role="alert" style={{ marginBottom: 14 }}>
          <div>
            <div className="alert-title">Payment not recorded</div>
            <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          </div>
        </div>
      ) : null}
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Payment details</h2>
          <span className="panel-note">All amounts in {currency}</span>
        </div>
        <div className="panel-body">
          <div className="form-grid">
            <div className="field">
              <label htmlFor="customerId">Customer</label>
              <select id="customerId" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                <option value="">Unassigned — apply later</option>
                {customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}{customer.external_ref ? ` · ${customer.external_ref}` : ""}
                  </option>
                ))}
              </select>
              <span className="hint">Unassigned payments can be matched during reconciliation.</span>
            </div>
            <div className="field">
              <label htmlFor="amount">Amount ({currency})</label>
              <input id="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required placeholder="0.00" />
              <span className="hint">Recorded exactly to the minor unit. No floating-point rounding.</span>
            </div>
            <div className="field">
              <label htmlFor="method">Method</label>
              <select id="method" value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="bank_transfer">Bank transfer</option>
                <option value="card">Card</option>
                <option value="cash">Cash</option>
                <option value="check">Check</option>
                <option value="direct_debit">Direct debit</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="receivedAt">Received date</label>
              <input id="receivedAt" type="date" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="reference">Payment reference</label>
              <input id="reference" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Bank reference or remittance id" />
            </div>
            <div className="field full">
              <label htmlFor="notes">Notes</label>
              <textarea id="notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Remittance detail, allocation instruction, or context for the reviewer" />
            </div>
          </div>
        </div>
      </div>
      <div className="form-actions">
        <button className="btn btn-primary" type="submit" disabled={pending}>
          {pending ? "Recording…" : "Record payment"}
        </button>
        <button type="button" className="btn" onClick={() => router.back()} disabled={pending}>Cancel</button>
        <span className="hint">Recording posts cash against customer credits. Allocation is a separate, reversible step.</span>
      </div>
    </form>
  );
}
