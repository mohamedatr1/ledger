/**
 * Development-only compatibility shim for `/api/runner/*`.
 *
 * Ledger has no runner/agent API. Some local browser tooling (embedded
 * previews and extensions) injects a script into pages served on localhost
 * that long-polls same-origin `/api/runner/claim`, `/api/runner/operations/claim`,
 * `/api/runner/lifecycle/claim` and `/api/runner/heartbeat`. When that tooling
 * is opened against the Ledger dev server, every poll previously logged a
 * 404.
 *
 * In development this route answers those probes with `204 No Content`
 * ("nothing to claim"), which is the conventional empty-claim response, so
 * the tooling stops treating the app as broken. In production the paths stay
 * a plain 404: Ledger exposes no runner surface.
 *
 * To stop the polls entirely, close the tab/tooling that injects them or
 * disable that extension for localhost; this shim only removes the 404s.
 */
export const dynamic = "force-dynamic";

function handle(): Response {
  if (process.env.NODE_ENV === "production") {
    return Response.json(
      { error: { code: "not_found", message: "Not found" } },
      { status: 404 },
    );
  }
  return new Response(null, { status: 204 });
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
