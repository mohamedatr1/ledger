"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest, describeError } from "@/lib/client";

export function ActionButton({
  endpoint,
  method = "POST",
  body,
  label,
  confirmMessage,
  variant = "default",
  small = false,
  doneMessage = "Done.",
}: {
  endpoint: string;
  method?: "POST" | "PATCH" | "DELETE";
  body?: Record<string, unknown>;
  label: string;
  confirmMessage?: string;
  variant?: "default" | "primary" | "danger";
  small?: boolean;
  doneMessage?: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run() {
    if (pending) return;
    if (confirmMessage && !window.confirm(confirmMessage)) return;
    setPending(true);
    setError(null);
    setDone(null);
    try {
      await apiRequest(endpoint, { method, body: body ?? {} });
      setDone(doneMessage);
      router.refresh();
    } catch (err) {
      setError(describeError(err).join(" "));
    } finally {
      setPending(false);
    }
  }

  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
      <button
        type="button"
        onClick={run}
        disabled={pending}
        className={`btn ${variant === "primary" ? "btn-primary" : variant === "danger" ? "btn-danger" : ""} ${small ? "btn-sm" : ""}`}
      >
        {pending ? "Working…" : label}
      </button>
      {error ? <span className="tiny" style={{ color: "var(--danger)" }} role="alert">{error}</span> : null}
      {done ? <span className="tiny" style={{ color: "var(--ok)" }} role="status">{done}</span> : null}
    </span>
  );
}
