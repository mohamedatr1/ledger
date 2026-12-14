"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { apiRequest, describeError } from "@/lib/client";

type FormElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function collectPayload(form: HTMLFormElement): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const elements = Array.from(form.elements) as FormElement[];
  for (const element of elements) {
    const name = element.name;
    if (!name || element.disabled) continue;
    if (element instanceof HTMLInputElement && element.type === "file") continue;
    if (
      element instanceof HTMLInputElement &&
      (element.type === "checkbox" || element.type === "radio")
    ) {
      if (element.type === "radio" && !element.checked) continue;
      payload[name] = element.checked;
      continue;
    }
    if (element instanceof HTMLInputElement && element.type === "number") {
      if (element.value === "") {
        if (element.dataset.emptyNull === "true") payload[name] = null;
        continue;
      }
      payload[name] = Number(element.value);
      continue;
    }
    if (element.value === "") {
      if (element.dataset.emptyNull === "true") payload[name] = null;
      continue;
    }
    payload[name] = element.value;
  }
  return payload;
}

export function ApiForm({
  endpoint,
  method = "POST",
  children,
  submitLabel,
  submitVariant = "primary",
  className = "",
  successMessage,
  redirectTo,
  confirmMessage,
  resetOnSuccess = false,
  extra,
  footer,
  disabled = false,
}: {
  endpoint: string;
  method?: "POST" | "PATCH" | "PUT" | "DELETE";
  children: ReactNode;
  submitLabel: string;
  submitVariant?: "primary" | "danger" | "default";
  className?: string;
  successMessage?: string;
  /** String template; `{id}` is replaced with the matching field from the response. */
  redirectTo?: string;
  confirmMessage?: string;
  resetOnSuccess?: boolean;
  extra?: Record<string, unknown>;
  footer?: ReactNode;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (confirmMessage && !window.confirm(confirmMessage)) return;
    const form = event.currentTarget;
    setPending(true);
    setErrors([]);
    setSuccess(null);
    try {
      const payload = { ...collectPayload(form), ...(extra ?? {}) };
      const result = await apiRequest<unknown>(endpoint, { method, body: payload });
      if (redirectTo) {
        const target = redirectTo.replace(/\{(\w+)\}/g, (_, key: string) => {
          const value = (result as Record<string, unknown> | null)?.[key];
          return encodeURIComponent(value === undefined || value === null ? "" : String(value));
        });
        router.push(target);
        router.refresh();
        return;
      }
      setSuccess(successMessage ?? "Saved.");
      if (resetOnSuccess) form.reset();
      router.refresh();
    } catch (err) {
      setErrors(describeError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className={className} noValidate>
      {errors.length > 0 ? (
        <div className="alert alert-error" role="alert" style={{ marginBottom: 12 }}>
          <div>
            <div className="alert-title">Action not completed</div>
            <ul>
              {errors.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
      {success ? (
        <div className="alert alert-success" role="status" style={{ marginBottom: 12 }}>
          {success}
        </div>
      ) : null}
      <fieldset disabled={pending || disabled}>
        {children}
        <div className="form-actions">
          <button
            type="submit"
            className={`btn ${submitVariant === "primary" ? "btn-primary" : submitVariant === "danger" ? "btn-danger" : ""}`}
          >
            {pending ? "Working…" : submitLabel}
          </button>
          {footer}
        </div>
      </fieldset>
    </form>
  );
}
