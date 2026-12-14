import { NextResponse } from "next/server";
import { transaction } from "@/db";
import { recordAudit } from "@/server/audit";
import { clearCsrfCookie, logout } from "@/server/auth";
import { withAuth } from "@/server/http";

export const POST = withAuth({}, async ({ req, actor }) => {
  const cookie = await logout(req);
  await transaction(async (db) =>
    recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "auth.logout",
      entityType: "user",
      entityId: actor.userId,
      summary: "Signed out",
    }),
  );
  const res = NextResponse.json({ data: { ok: true } });
  res.headers.append("set-cookie", cookie);
  res.headers.append("set-cookie", clearCsrfCookie());
  return res;
});
