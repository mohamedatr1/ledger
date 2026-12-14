"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest, describeError } from "@/lib/client";

export function PromptActionButton({
  endpoint,
  body,
  label,
  promptLabel,
  confirmMessage,
  variant = "default",
  small = true,
}: {
  endpoint: string;
  body?: Record<string, unknown>;
  label: string;
  promptLabel: string;
  confirmMessage?: string;
  variant?: "default" | "primary" | "danger";
  small?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    const reason = window.prompt(promptLabel);
    if (reason === null) return;
    if (reason.trim().length < 3) {
      setError("Provide at least 3 characters.");
      return;
    }
    if (confirmMessage && !window.confirm(confirmMessage)) return;
    setPending(true);
    setError(null);
    try {
      await apiRequest(endpoint, { method: "POST", body: { reason, ...(body ?? {}) } });
      router.refresh();
    } catch (err) {
      setError(describeError(err).join(" "));
    } finally {
      setPending(false);
    }
  }

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
      <button
        type="button"
        className={`btn ${variant === "danger" ? "btn-danger" : variant === "primary" ? "btn-primary" : ""} ${small ? "btn-sm" : ""}`}
        onClick={run}
        disabled={pending}
      >
        {pending ? "Working…" : label}
      </button>
      {error ? <span className="tiny" style={{ color: "var(--danger)" }} role="alert">{error}</span> : null}
    </span>
  );
}
