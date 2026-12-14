import { NextResponse } from "next/server";
import { transaction } from "@/db";
import { recordAudit } from "@/server/audit";
import { clientIp, rateLimit, readJson, withPublic } from "@/server/http";
import { sha256Hex } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { login } from "@/server/auth";
import { loginSchema } from "@/server/schemas";
import { listOrganizationsForUser } from "@/server/orgs";
import { capabilitiesFor } from "@/lib/rbac";

export const POST = withPublic(async ({ req }) => {
  const ip = clientIp(req);
  rateLimit("login:global", 200, 60 * 1000);
  rateLimit(`login:ip:${ip}`, 10, 5 * 60 * 1000);
  const body = await readJson(req, loginSchema);
  rateLimit(`login:email:${sha256Hex(body.email.trim().toLowerCase())}`, 8, 5 * 60 * 1000);

  let result;
  try {
    result = await login(body.email, body.password, {
      ip,
      userAgent: req.headers.get("user-agent"),
    });
  } catch (err) {
    logger.warn("authentication failed", {
      ip,
      emailHash: sha256Hex(body.email.trim().toLowerCase()),
      reason: err instanceof Error ? err.message : "unknown",
    });
    throw err;
  }
  await transaction(async (db) =>
    recordAudit(
      db,
      result.actor.orgId,
      { userId: result.actor.userId, label: result.actor.userName, ip },
      {
        action: "auth.login",
        entityType: "user",
        entityId: result.actor.userId,
        summary: "Signed in",
        metadata: { email: result.actor.email },
      },
    ),
  );

  const res = NextResponse.json({
    data: {
      user: {
        id: result.actor.userId,
        name: result.actor.userName,
        email: result.actor.email,
      },
      organization: {
        id: result.actor.orgId,
        name: result.actor.orgName,
        slug: result.actor.orgSlug,
        baseCurrency: result.actor.baseCurrency,
        role: result.actor.role,
      },
      organizations: (await listOrganizationsForUser(result.actor.userId)).map((o) => ({
        id: o.id,
        name: o.name,
        slug: o.slug,
        role: o.role,
      })),
      capabilities: capabilitiesFor(result.actor.role),
      csrfToken: result.csrfToken,
    },
  });
  res.headers.append("set-cookie", result.cookie);
  res.headers.append("set-cookie", result.csrfCookie);
  return res;
});
