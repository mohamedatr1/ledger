/**
 * Development-only compatibility shim for `/api/runner/*`.
 *
 * Ledger has no runner/agent API. Some local browser tooling (embedded
 * previews and extensions) injects a script into pages served on localhost
 * that polls same-origin `/api/runner/claim`, `/api/runner/operations/claim`,
 * `/api/runner/lifecycle/claim` and `/api/runner/heartbeat`. When that
 * tooling is opened against the Ledger dev server, every poll previously
 * logged a 404 — and an immediate empty reply makes the poller recurse
 * almost instantly, flooding the dev log with 204s instead.
 *
 * Claim endpoints follow long-poll semantics here: in development the
 * request is held briefly (there is never any work to hand out) and then
 * answered with `204 No Content` ("nothing to claim"), which spaces polls
 * out to a sane cadence. Heartbeats are answered immediately. In production
 * the paths stay a plain 404: Ledger exposes no runner surface.
 *
 * To stop the polls entirely, close the tab/tooling that injects them or
 * disable that extension for localhost; this shim only keeps the dev log
 * quiet and error-free.
 */
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

const CLAIM_HOLD_MS = 20_000;

type RouteContext = { params: Promise<{ path: string[] }> };

async function handle(req: NextRequest, ctx: RouteContext): Promise<Response> {
  if (process.env.NODE_ENV === "production") {
    return Response.json(
      { error: { code: "not_found", message: "Not found" } },
      { status: 404 },
    );
  }
  const path = (await ctx.params).path.join("/");
  if (path.endsWith("claim")) {
    await new Promise((resolve) => setTimeout(resolve, CLAIM_HOLD_MS));
  }
  void req;
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
