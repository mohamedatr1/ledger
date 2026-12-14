"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { apiRequest, describeError } from "@/lib/client";
import { basisPointsOf, formatMinor, parseMoney } from "@/lib/money";

interface Line {
  key: string;
  description: string;
  quantity: string;
  unitPrice: string;
}

let counter = 0;
function newLine(): Line {
  counter += 1;
  return { key: `line-${counter}`, description: "", quantity: "1", unitPrice: "" };
}

export function InvoiceForm({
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
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const [customerId, setCustomerId] = useState(defaultCustomerId ?? "");
  const [issueDate, setIssueDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [taxRate, setTaxRate] = useState("0");
  const [status, setStatus] = useState<"issued" | "draft">("issued");
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const totals = useMemo(() => {
    let subtotal = 0;
    let invalid = false;
    for (const line of lines) {
      try {
        const quantity = Number(line.quantity);
        if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("Invalid quantity");
        const unit = parseMoney(line.unitPrice || "0", currency);
        subtotal += quantity * unit;
      } catch {
        invalid = true;
      }
    }
    const bps = Math.max(0, Math.min(10000, Math.round((Number(taxRate) || 0) * 100)));
    const tax = basisPointsOf(subtotal, bps);
    return { subtotal, tax, total: subtotal + tax, bps, invalid };
  }, [lines, taxRate, currency]);

  function updateLine(key: string, patch: Partial<Line>) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  async function submit() {
    setPending(true);
    setErrors([]);
    const clientErrors: string[] = [];
    if (!customerId) clientErrors.push("Select a customer");
    if (dueDate < issueDate) clientErrors.push("Due date cannot be before the issue date");
    const payloadLines = lines.map((line, index) => {
      const quantity = Number(line.quantity);
      if (!line.description.trim()) clientErrors.push(`Line ${index + 1} needs a description`);
      if (!Number.isInteger(quantity) || quantity <= 0) clientErrors.push(`Line ${index + 1} quantity must be a positive whole number`);
      let unitPrice = "0";
      try {
        parseMoney(line.unitPrice || "0", currency);
        unitPrice = line.unitPrice || "0";
      } catch {
        clientErrors.push(`Line ${index + 1} unit price is invalid for ${currency}`);
      }
      return { description: line.description, quantity, unitPrice };
    });
    if (clientErrors.length) {
      setErrors(clientErrors);
      setPending(false);
      return;
    }
    try {
      const result = await apiRequest<{ id: string }>("/api/v1/invoices", {
        method: "POST",
        body: {
          customerId,
          issueDate,
          dueDate,
          taxRateBps: totals.bps,
          status,
          notes: notes || null,
          lines: payloadLines,
        },
      });
      router.push(`/invoices/${result.id}`);
      router.refresh();
    } catch (err) {
      setErrors(describeError(err));
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      noValidate
    >
      {errors.length > 0 ? (
        <div className="alert alert-error" role="alert" style={{ marginBottom: 14 }}>
          <div>
            <div className="alert-title">Invoice not created</div>
            <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          </div>
        </div>
      ) : null}

      <div className="panel">
        <div className="panel-head"><h2 className="panel-title">Invoice details</h2></div>
        <div className="panel-body">
          <div className="form-grid">
            <div className="field">
              <label htmlFor="customerId">Customer</label>
              <select id="customerId" value={customerId} onChange={(e) => setCustomerId(e.target.value)} required>
                <option value="">Select a customer…</option>
                {customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}{customer.external_ref ? ` · ${customer.external_ref}` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="status">Create as</label>
              <select id="status" value={status} onChange={(e) => setStatus(e.target.value as "issued" | "draft")}>
                <option value="issued">Issued — post to ledger now</option>
                <option value="draft">Draft — no ledger entry</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="issueDate">Issue date</label>
              <input id="issueDate" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="dueDate">Due date</label>
              <input id="dueDate" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} required />
            </div>
          </div>

          <div className="form-section-label">Line items</div>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th style={{ width: "48%" }}>Description</th>
                  <th style={{ width: 110 }}>Quantity</th>
                  <th style={{ width: 150 }}>Unit price ({currency})</th>
                  <th className="num" style={{ width: 130 }}>Amount</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {lines.map((line, index) => {
                  let amount: number | null = null;
                  try {
                    amount = Number(line.quantity) * parseMoney(line.unitPrice || "0", currency);
                  } catch {
                    amount = null;
                  }
                  return (
                    <tr key={line.key}>
                      <td>
                        <label className="visually-hidden" htmlFor={`desc-${line.key}`}>Line {index + 1} description</label>
                        <input id={`desc-${line.key}`} className="input" value={line.description} onChange={(e) => updateLine(line.key, { description: e.target.value })} placeholder="Service or item description" required />
                      </td>
                      <td>
                        <label className="visually-hidden" htmlFor={`qty-${line.key}`}>Line {index + 1} quantity</label>
                        <input id={`qty-${line.key}`} className="input" type="number" min={1} step={1} value={line.quantity} onChange={(e) => updateLine(line.key, { quantity: e.target.value })} />
                      </td>
                      <td>
                        <label className="visually-hidden" htmlFor={`price-${line.key}`}>Line {index + 1} unit price</label>
                        <input id={`price-${line.key}`} className="input" inputMode="decimal" value={line.unitPrice} onChange={(e) => updateLine(line.key, { unitPrice: e.target.value })} placeholder="0.00" />
                      </td>
                      <td className="num">{amount === null ? "—" : formatMinor(amount, currency)}</td>
                      <td className="actions">
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => setLines((current) => (current.length > 1 ? current.filter((l) => l.key !== line.key) : current))}
                          aria-label={`Remove line ${index + 1}`}
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="form-actions" style={{ marginTop: 10 }}>
            <button type="button" className="btn btn-sm" onClick={() => setLines((current) => [...current, newLine()])}>
              Add line
            </button>
          </div>

          <div className="form-grid" style={{ marginTop: 20 }}>
            <div className="field">
              <label htmlFor="taxRate">Tax rate (%)</label>
              <input id="taxRate" inputMode="decimal" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} />
              <span className="hint">Applied to the subtotal. Rounded half-up to the currency precision.</span>
            </div>
            <div className="field full">
              <label htmlFor="notes">Notes</label>
              <textarea id="notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="References, purchase order number, payment terms" />
            </div>
          </div>

          <div className="divider" />
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <table style={{ minWidth: 280 }}>
              <tbody>
                <tr><td className="muted small" style={{ padding: "3px 0" }}>Subtotal</td><td className="num tabular" style={{ padding: "3px 0 3px 24px" }}>{formatMinor(totals.subtotal, currency)}</td></tr>
                <tr><td className="muted small" style={{ padding: "3px 0" }}>Tax ({(totals.bps / 100).toFixed(2)}%)</td><td className="num tabular" style={{ padding: "3px 0 3px 24px" }}>{formatMinor(totals.tax, currency)}</td></tr>
                <tr><td className="strong" style={{ padding: "8px 0 0", borderTop: "1px solid var(--line)" }}>Total</td><td className="num strong tabular" style={{ padding: "8px 0 0 24px", borderTop: "1px solid var(--line)" }}>{formatMinor(totals.total, currency)} {currency}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="form-actions">
        <button className="btn btn-primary" type="submit" disabled={pending}>
          {pending ? "Creating…" : status === "issued" ? "Create and post invoice" : "Save draft"}
        </button>
        <button type="button" className="btn" onClick={() => router.back()} disabled={pending}>Cancel</button>
        <span className="hint">Issued invoices post a balanced journal and become immutable.</span>
      </div>
    </form>
  );
}
