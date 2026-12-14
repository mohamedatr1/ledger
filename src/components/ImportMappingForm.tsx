"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest, describeError } from "@/lib/client";

type Mapping = {
  hasHeader: boolean;
  date: number;
  description: number;
  amount: number;
  debit: number;
  credit: number;
  reference: number;
  counterparty: number;
  currency: number;
  dateFormat: "auto" | "ymd" | "dmy" | "mdy";
};

const FIELDS: Array<{ key: keyof Mapping; label: string }> = [
  { key: "date", label: "Transaction date (required)" },
  { key: "description", label: "Description (required)" },
  { key: "amount", label: "Signed amount" },
  { key: "debit", label: "Debit / money out" },
  { key: "credit", label: "Credit / money in" },
  { key: "reference", label: "Reference" },
  { key: "counterparty", label: "Counterparty" },
  { key: "currency", label: "Currency" },
];

export function ImportMappingForm({
  importId,
  headers,
  initial,
  resolvedDateFormat,
}: {
  importId: string;
  headers: string[];
  initial: Mapping;
  resolvedDateFormat?: string;
}) {
  const router = useRouter();
  const [mapping, setMapping] = useState<Mapping>(initial);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState<string | null>(null);

  function update(key: keyof Mapping, value: number | string) {
    setMapping((current) => ({ ...current, [key]: value }));
  }

  async function submit() {
    setPending(true);
    setErrors([]);
    setResult(null);
    try {
      const res = await apiRequest<{ valid: number; invalid: number; duplicate: number }>(
        `/api/v1/imports/${importId}/remap`,
        { method: "POST", body: mapping },
      );
      setResult(
        `Mapping applied: ${res.valid} valid, ${res.invalid} invalid, ${res.duplicate} duplicate row(s).`,
      );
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
      {errors.length > 0 ? (
        <div className="alert alert-error" role="alert" style={{ marginBottom: 12 }}>
          <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      ) : null}
      {result ? <div className="alert alert-success" role="status" style={{ marginBottom: 12 }}>{result}</div> : null}
      <div className="form-grid">
        {FIELDS.map((field) => (
          <div className="field" key={field.key}>
            <label htmlFor={`map-${field.key}`}>{field.label}</label>
            <select
              id={`map-${field.key}`}
              value={String(mapping[field.key])}
              onChange={(e) => update(field.key, Number(e.target.value))}
            >
              <option value="-1">Not used</option>
              {headers.map((header, index) => (
                <option key={index} value={index}>
                  {index + 1}. {header || `Column ${index + 1}`}
                </option>
              ))}
            </select>
          </div>
        ))}
        <div className="field">
          <label htmlFor="map-dateFormat">Date format</label>
          <select
            id="map-dateFormat"
            value={mapping.dateFormat}
            onChange={(e) => update("dateFormat", e.target.value)}
          >
            <option value="auto">Auto-detect</option>
            <option value="ymd">YYYY-MM-DD</option>
            <option value="dmy">DD/MM/YYYY</option>
            <option value="mdy">MM/DD/YYYY</option>
          </select>
          {resolvedDateFormat ? <span className="hint">Last resolved: {resolvedDateFormat.toUpperCase()}</span> : null}
        </div>
      </div>
      <div className="callout" style={{ marginTop: 14 }}>
        Use either a single signed amount column, or separate debit and credit columns — not both. Inflows are
        positive; outflows negative. Date ambiguity defaults to month-first for USD and day-first otherwise.
      </div>
      <div className="form-actions">
        <button className="btn btn-primary" type="submit" disabled={pending}>
          {pending ? "Validating…" : "Apply mapping and validate"}
        </button>
      </div>
    </form>
  );
}
