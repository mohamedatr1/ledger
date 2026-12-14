"use client";

export class ApiError extends Error {
  code: string;
  status: number;
  details: unknown;
  requestId?: string;
  constructor(message: string, code: string, status: number, details: unknown, requestId?: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
    this.requestId = requestId;
  }
}

export function csrfToken(): string {
  const match = /(?:^|;\s*)ledger_csrf=([^;]+)/.exec(document.cookie);
  return match ? decodeURIComponent(match[1]) : "";
}

export interface ApiEnvelope<T> {
  data: T;
  meta?: Record<string, unknown>;
}

export async function apiRequest<T = unknown>(
  path: string,
  options: { method?: string; body?: unknown; formData?: FormData } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET" && method !== "HEAD") {
    headers["x-csrf-token"] = csrfToken();
  }
  let body: BodyInit | undefined;
  if (options.formData) {
    body = options.formData;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await fetch(path, {
    method,
    headers,
    body,
    credentials: "same-origin",
    cache: "no-store",
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const error = (payload as { error?: { message?: string; code?: string; details?: unknown; requestId?: string } })
      ?.error;
    if (res.status === 401 && !path.includes("/auth/login")) {
      if (typeof window !== "undefined") window.location.href = "/login";
    }
    throw new ApiError(
      error?.message ?? `Request failed (${res.status})`,
      error?.code ?? "internal_error",
      res.status,
      error?.details,
      error?.requestId,
    );
  }
  return ((payload as ApiEnvelope<T>)?.data ?? (payload as T)) as T;
}

export function describeError(err: unknown): string[] {
  if (err instanceof ApiError) {
    const lines = [err.message];
    if (Array.isArray(err.details)) {
      for (const d of err.details as Array<{ path?: string; message?: string }>) {
        if (d?.message) lines.push(d.path ? `${d.path}: ${d.message}` : d.message);
      }
    } else if (err.details && typeof err.details === "object") {
      const details = err.details as { samples?: Array<{ row: number; errors: string[] }>; invalidCount?: number };
      if (details.samples) {
        for (const s of details.samples.slice(0, 3)) lines.push(`Row ${s.row}: ${s.errors.join("; ")}`);
      }
    }
    return lines;
  }
  if (err instanceof Error) return [err.message];
  return ["Something went wrong. The request was not completed."];
}
