"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest, describeError } from "@/lib/client";
import { formatMinor, minorToDecimalString } from "@/lib/money";

export function PaymentAllocationForm({
  paymentId,
  currency,
  availableMinor,
  invoices,
}: {
  paymentId: string;
  currency: string;
  availableMinor: number;
  invoices: Array<{ id: string; number: string; due_date: string; outstanding_minor: number }>;
}) {
  const router = useRouter();
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [success, setSuccess] = useState<string | null>(null);

  if (invoices.length === 0) {
    return <p className="small muted">This customer has no open invoices. The payment remains available as an unapplied credit.</p>;
  }

  async function submit() {
    if (!invoiceId) {
      setErrors(["Select an invoice"]);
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
      setSuccess("Payment applied to the invoice.");
      setAmount("");
      router.refresh();
    } catch (err) {
      setErrors(describeError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {errors.length > 0 ? <div className="alert alert-error" role="alert"><ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul></div> : null}
      {success ? <div className="alert alert-success" role="status">{success}</div> : null}
      <div className="form-grid">
        <div className="field full">
          <label htmlFor="allocate-invoice">Open invoice</label>
          <select
            id="allocate-invoice"
            value={invoiceId}
            onChange={(e) => {
              setInvoiceId(e.target.value);
              const invoice = invoices.find((i) => i.id === e.target.value);
              setAmount(invoice ? minorToDecimalString(Math.min(invoice.outstanding_minor, availableMinor), currency) : "");
            }}
          >
            <option value="">Select an invoice…</option>
            {invoices.map((invoice) => (
              <option key={invoice.id} value={invoice.id}>
                {invoice.number} · due {invoice.due_date} · outstanding {(invoice.outstanding_minor / 100).toFixed(2)} {currency}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="allocate-amount">Amount ({currency})</label>
          <input id="allocate-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />
          <span className="hint">Available: {formatMinor(availableMinor, currency)} {currency}</span>
        </div>
        <div className="field" style={{ justifyContent: "flex-end" }}>
          <button className="btn btn-primary" type="submit" disabled={pending}>{pending ? "Applying…" : "Apply to invoice"}</button>
        </div>
      </div>
    </form>
  );
}
