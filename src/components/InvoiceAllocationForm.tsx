"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest, describeError } from "@/lib/client";
import { formatMinor, minorToDecimalString } from "@/lib/money";

export function InvoiceAllocationForm({
  invoiceId,
  currency,
  outstandingMinor,
  payments,
}: {
  invoiceId: string;
  currency: string;
  outstandingMinor: number;
  payments: Array<{
    id: string;
    unallocated_minor: number;
    received_at: string;
    reference: string | null;
    method: string;
  }>;
}) {
  const router = useRouter();
  const [paymentId, setPaymentId] = useState("");
  const [amount, setAmount] = useState("");
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [success, setSuccess] = useState<string | null>(null);

  const selected = payments.find((p) => p.id === paymentId);
  const suggested = selected ? minorToDecimalString(Math.min(selected.unallocated_minor, outstandingMinor), currency) : "";

  async function submit() {
    if (!paymentId) {
      setErrors(["Select a payment to apply"]);
      return;
    }
    setPending(true);
    setErrors([]);
    setSuccess(null);
    try {
      await apiRequest(`/api/v1/payments/${paymentId}/allocate`, {
        method: "POST",
        body: { invoiceId, amount },
      });
      setSuccess("Payment applied.");
      setAmount("");
      router.refresh();
    } catch (err) {
      setErrors(describeError(err));
    } finally {
      setPending(false);
    }
  }

  if (payments.length === 0) {
    return (
      <p className="small muted">
        No unapplied payments are available for this customer. Record a payment first, then apply it here.
      </p>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {errors.length > 0 ? (
        <div className="alert alert-error" role="alert"><ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul></div>
      ) : null}
      {success ? <div className="alert alert-success" role="status">{success}</div> : null}
      <div className="form-grid">
        <div className="field full">
          <label htmlFor="apply-payment">Unapplied payment</label>
          <select
            id="apply-payment"
            value={paymentId}
            onChange={(e) => {
              setPaymentId(e.target.value);
              const p = payments.find((x) => x.id === e.target.value);
              setAmount(p ? minorToDecimalString(Math.min(p.unallocated_minor, outstandingMinor), currency) : "");
            }}
          >
            <option value="">Select a payment…</option>
            {payments.map((payment) => (
              <option key={payment.id} value={payment.id}>
                {payment.received_at.slice(0, 10)} · {payment.reference ?? payment.id.slice(-6)} · available{" "}
                {formatMinor(payment.unallocated_minor, currency)} {currency}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="apply-amount">Amount ({currency})</label>
          <input
            id="apply-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={suggested || "0.00"}
            required
          />
          <span className="hint">
            Outstanding: {formatMinor(outstandingMinor, currency)} {currency}
          </span>
        </div>
        <div className="field" style={{ justifyContent: "flex-end" }}>
          <button className="btn btn-primary" type="submit" disabled={pending}>
            {pending ? "Applying…" : "Apply payment"}
          </button>
        </div>
      </div>
    </form>
  );
}
