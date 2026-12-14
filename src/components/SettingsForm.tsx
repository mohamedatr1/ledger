"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest, describeError } from "@/lib/client";

export function SettingsForm({
  organization,
  settings,
  disabled,
}: {
  organization: { name: string; timezone: string; invoice_prefix: string };
  settings: {
    autoReconcileEnabled: boolean;
    dateToleranceDays: number;
    duplicateWindowDays: number;
    autoReconcileMinScore: number;
  };
  disabled: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState(organization.name);
  const [timezone, setTimezone] = useState(organization.timezone);
  const [prefix, setPrefix] = useState(organization.invoice_prefix);
  const [auto, setAuto] = useState(settings.autoReconcileEnabled);
  const [tolerance, setTolerance] = useState(String(settings.dateToleranceDays));
  const [duplicateWindow, setDuplicateWindow] = useState(String(settings.duplicateWindowDays));
  const [minScore, setMinScore] = useState(String(settings.autoReconcileMinScore));
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [success, setSuccess] = useState<string | null>(null);

  async function submit() {
    setPending(true);
    setErrors([]);
    setSuccess(null);
    try {
      await apiRequest("/api/v1/settings", {
        method: "PATCH",
        body: {
          name,
          timezone,
          invoicePrefix: prefix,
          settings: {
            autoReconcileEnabled: auto,
            dateToleranceDays: Number(tolerance),
            duplicateWindowDays: Number(duplicateWindow),
            autoReconcileMinScore: Number(minScore),
          },
        },
      });
      setSuccess("Organization settings saved.");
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
      {success ? <div className="alert alert-success" role="status" style={{ marginBottom: 12 }}>{success}</div> : null}
      <fieldset disabled={disabled || pending}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="org-name">Organization name</label>
            <input id="org-name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} />
          </div>
          <div className="field">
            <label htmlFor="org-timezone">Timezone</label>
            <input id="org-timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="America/New_York" />
            <span className="hint">Stored for operational context; reports use UTC date boundaries.</span>
          </div>
          <div className="field">
            <label htmlFor="org-prefix">Invoice prefix</label>
            <input id="org-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={8} />
          </div>
        </div>

        <div className="form-section-label">Reconciliation policy</div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="tolerance">Date tolerance (days)</label>
            <input id="tolerance" type="number" min={0} max={30} value={tolerance} onChange={(e) => setTolerance(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="duplicateWindow">Duplicate review window (days)</label>
            <input id="duplicateWindow" type="number" min={0} max={90} value={duplicateWindow} onChange={(e) => setDuplicateWindow(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="minScore">Auto-match minimum score</label>
            <input id="minScore" type="number" min={80} max={100} value={minScore} onChange={(e) => setMinScore(e.target.value)} />
            <span className="hint">Only applied when auto-match is enabled.</span>
          </div>
          <div className="field" style={{ justifyContent: "center" }}>
            <label className="checkbox">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              <span>
                <strong>Enable automatic reconciliation</strong>
                <span className="hint" style={{ display: "block" }}>
                  Confirms only exact-amount, reference-backed, unambiguous matches. Off by default.
                </span>
              </span>
            </label>
          </div>
        </div>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={disabled || pending}>
            {pending ? "Saving…" : "Save settings"}
          </button>
          {disabled ? <span className="hint">Your role can view but not modify organization settings.</span> : null}
        </div>
      </fieldset>
    </form>
  );
}
