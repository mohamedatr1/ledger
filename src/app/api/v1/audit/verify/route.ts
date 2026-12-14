import { getDb } from "@/db";
import { verifyAuditChain } from "@/server/audit";
import { withAuth } from "@/server/http";

export const GET = withAuth({ capability: "audit:read" }, async ({ actor }) => {
  return { data: verifyAuditChain(getDb(), actor.orgId) };
});
