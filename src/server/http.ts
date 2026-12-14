import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError, type ZodType } from "zod";
import { AppError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { logger } from "@/lib/logger";
import type { Capability } from "@/lib/rbac";
import { resolveActorFromRequest, type Actor } from "@/server/auth";
import { requireCapability } from "@/lib/actor";

export type RouteParams = Record<string, string>;

type Handler = (args: {
  req: NextRequest;
  actor: Actor;
  params: RouteParams;
  requestId: string;
}) => Promise<unknown> | unknown;

type PublicHandler = (args: {
  req: NextRequest;
  params: RouteParams;
  requestId: string;
}) => Promise<unknown> | unknown;

interface RouteContext {
  params: Promise<RouteParams>;
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Only honour forwarding headers when the deployment explicitly declares a
 * trusted reverse proxy. Direct-internet deployments can spoof these headers,
 * which would bypass IP-based rate limiting.
 */
export function clientIp(req: NextRequest): string {
  if (process.env.LEDGER_TRUST_PROXY === "true") {
    const forwarded = req.headers.get("x-forwarded-for");
    if (forwarded) return forwarded.split(",")[0].trim().slice(0, 64);
    const real = req.headers.get("x-real-ip");
    if (real) return real.trim().slice(0, 64);
  }
  return "local";
}

export function isInternalAuthorized(req: NextRequest): boolean {
  const expected = process.env.LEDGER_INTERNAL_TOKEN;
  if (!expected) return false;
  const provided = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyOrigin(req: NextRequest): void {
  const origin = req.headers.get("origin");
  if (!origin) return;
  const host = req.headers.get("host");
  try {
    const originHost = new URL(origin).host;
    if (!host || originHost !== host) {
      throw new AppError("forbidden", 403, "Cross-origin request rejected");
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("forbidden", 403, "Invalid origin header");
  }
}

export function verifyCsrf(req: NextRequest, actor: Actor): void {
  const header = req.headers.get("x-csrf-token");
  if (!header || header.length < 10) {
    throw new AppError("forbidden", 403, "Missing CSRF token");
  }
  const cookieHeader = req.headers.get("cookie") ?? "";
  const match = /(?:^|;\s*)ledger_csrf=([^;]+)/.exec(cookieHeader);
  const cookieToken = match ? decodeURIComponent(match[1]) : "";
  if (cookieToken !== header || actor.csrfToken !== header) {
    throw new AppError("forbidden", 403, "Invalid CSRF token");
  }
}

function mapDatabaseError(err: unknown): AppError | null {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes("duplicate key value violates unique constraint")) {
    return new AppError("conflict", 409, "A record with those details already exists");
  }
  const known: Array<[string, number, AppError["code"]]> = [
    ["tenant_mismatch", 404, "not_found"],
    ["journal_unbalanced", 422, "unbalanced_journal"],
    ["currency_mismatch", 422, "validation_error"],
    ["journal_immutable", 409, "invalid_transition"],
    ["journal_invalid_reversal", 409, "invalid_transition"],
    ["invoice_immutable", 409, "invalid_transition"],
    ["invoice_not_allocatable", 409, "invalid_transition"],
    ["invoice_not_adjustable", 409, "invalid_transition"],
    ["payment_not_allocatable", 409, "invalid_transition"],
    ["payment_not_refundable", 409, "invalid_transition"],
    ["payment_immutable", 409, "invalid_transition"],
    ["allocation_immutable", 409, "invalid_transition"],
    ["reconciliation_immutable", 409, "invalid_transition"],
    ["reconciliation_required", 409, "invalid_transition"],
    ["audit_immutable", 409, "invalid_transition"],
    ["invalid_transition", 409, "invalid_transition"],
    ["payment_over_allocated", 409, "conflict"],
    ["invoice_over_allocated", 409, "conflict"],
    ["refund_exceeds_unallocated", 409, "conflict"],
    ["adjustment_exceeds_outstanding", 409, "conflict"],
  ];
  for (const [needle, status, code] of known) {
    if (message.includes(needle)) {
      return new AppError(code, status, humanizeTrigger(message));
    }
  }
  return null;
}

function humanizeTrigger(message: string): string {
  const [code, ...rest] = message.split(":");
  const detail = rest.join(":").trim();
  if (detail) return detail.charAt(0).toUpperCase() + detail.slice(1);
  return code.replace(/_/g, " ");
}

export function jsonError(err: unknown, requestId: string): NextResponse {
  if (err instanceof AppError) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message, details: err.details, requestId } },
      { status: err.status },
    );
  }
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message: "Some fields are invalid",
          details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
          requestId,
        },
      },
      { status: 422 },
    );
  }
  const mapped = mapDatabaseError(err);
  if (mapped) {
    return NextResponse.json(
      { error: { code: mapped.code, message: mapped.message, requestId } },
      { status: mapped.status },
    );
  }
  logger.error("Unhandled API error", {
    requestId,
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  return NextResponse.json(
    {
      error: {
        code: "internal_error",
        message: "An unexpected error occurred. The request was not completed.",
        requestId,
      },
    },
    { status: 500 },
  );
}

function finish(result: unknown, requestId: string, status?: number): NextResponse {
  if (result instanceof Response) return result as NextResponse;
  const res = NextResponse.json(result ?? { ok: true }, { status: status ?? 200 });
  res.headers.set("x-request-id", requestId);
  return res;
}

export function withAuth(
  opts: { capability?: Capability; status?: number },
  handler: Handler,
) {
  return async (req: NextRequest, context: RouteContext) => {
    const requestId = newId("req");
    const started = Date.now();
    try {
      if (MUTATING.has(req.method)) {
        verifyOrigin(req);
      }
      const actor = await resolveActorFromRequest(req);
      if (!actor) throw new AppError("unauthorized", 401, "Sign in to continue");
      if (MUTATING.has(req.method)) verifyCsrf(req, actor);
      if (opts.capability) requireCapability(actor, opts.capability);
      const params = context?.params ? await context.params : {};
      const result = await handler({ req, actor, params, requestId });
      logger.info("api request", {
        requestId,
        method: req.method,
        path: new URL(req.url).pathname,
        status: opts.status ?? 200,
        ms: Date.now() - started,
        orgId: actor.orgId,
        userId: actor.userId,
      });
      return finish(result, requestId, opts.status);
    } catch (err) {
      const res = jsonError(err, requestId);
      logger.warn("api request failed", {
        requestId,
        method: req.method,
        path: new URL(req.url).pathname,
        status: res.status,
        ms: Date.now() - started,
        code: err instanceof AppError ? err.code : "internal_error",
        message: err instanceof Error ? err.message : String(err),
      });
      res.headers.set("x-request-id", requestId);
      return res;
    }
  };
}

export function withPublic(handler: PublicHandler) {
  return async (req: NextRequest, context: RouteContext) => {
    const requestId = newId("req");
    try {
      if (MUTATING.has(req.method)) verifyOrigin(req);
      const params = context?.params ? await context.params : {};
      const result = await handler({ req, params, requestId });
      return finish(result, requestId);
    } catch (err) {
      const res = jsonError(err, requestId);
      res.headers.set("x-request-id", requestId);
      return res;
    }
  };
}

/** Read and validate a JSON request body. */
const MAX_JSON_BYTES = 2_000_000;

export async function readJson<T>(req: NextRequest, schema: ZodType<T>) {
  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > MAX_JSON_BYTES) {
    throw new AppError("validation_error", 413, "Request body is too large");
  }
  const reader = req.body?.getReader();
  if (!reader) throw new AppError("validation_error", 422, "Request body must be valid JSON");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_JSON_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new AppError("validation_error", 413, "Request body is too large");
    }
    chunks.push(value);
  }
  let body: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      chunks.length === 1 ? chunks[0] : Buffer.concat(chunks.map((c) => Buffer.from(c))),
    );
    body = JSON.parse(text);
  } catch {
    throw new AppError("validation_error", 422, "Request body must be valid JSON");
  }
  return schema.parse(body);
}

export interface Page {
  page: number;
  pageSize: number;
  offset: number;
}

export function readPage(searchParams: URLSearchParams): Page {
  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
  const pageSizeRaw = Number(searchParams.get("pageSize") ?? 25) || 25;
  const pageSize = Math.min(100, Math.max(1, pageSizeRaw));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function pageMeta(page: Page, total: number) {
  return {
    page: page.page,
    pageSize: page.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / page.pageSize)),
  };
}

// ---------------------------------------------------------------------------
// Rate limiting (single-instance, in-memory; documented limitation)
// ---------------------------------------------------------------------------

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

export function resetRateLimits() {
  buckets.clear();
}

export function rateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    if (buckets.size > 10_000) {
      for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    }
    return;
  }
  existing.count += 1;
  if (existing.count > limit) {
    const retryAfter = Math.ceil((existing.resetAt - now) / 1000);
    throw new AppError(
      "rate_limited",
      429,
      `Too many requests. Try again in ${retryAfter} seconds.`,
      { retryAfter },
    );
  }
}
