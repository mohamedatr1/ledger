import { dispatchOutbox } from "@/server/outbox";
import { clientIp, isInternalAuthorized, rateLimit, withPublic } from "@/server/http";
import { AppError } from "@/lib/errors";

export const POST = withPublic(async ({ req }) => {
  rateLimit(`internal-outbox:${clientIp(req)}`, 30, 60_000);
  if (!process.env.LEDGER_INTERNAL_TOKEN) {
    throw new AppError("internal_error", 503, "LEDGER_INTERNAL_TOKEN is not configured");
  }
  if (!isInternalAuthorized(req)) {
    throw new AppError("forbidden", 403, "Invalid internal token");
  }
  const result = dispatchOutbox(100);
  return { data: result };
});

