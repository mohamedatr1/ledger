import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { getDb, nowIso, transaction, type Db } from "@/db";
import { AppError, unauthorized } from "@/lib/errors";
import { newId, randomToken, sha256Hex } from "@/lib/ids";
import { burnPasswordCheck, hashPassword, verifyPassword } from "@/lib/password";
import type { Capability, Role } from "@/lib/rbac";
import { requireCapability as requireActorCapability, type ServiceActor } from "@/lib/actor";

export { hashPassword, verifyPassword, burnPasswordCheck };

export const SESSION_COOKIE = "ledger_session";
export const CSRF_COOKIE = "ledger_csrf";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get("cookie") ?? "";
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    out[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

export interface SessionRow {
  session_id: string;
  csrf_token: string;
  expires_at: string;
  active_org_id: string | null;
  revoked_at: string | null;
  user_id: string;
  user_name: string;
  email: string;
  disabled_at: string | null;
}

export interface Actor {
  userId: string;
  userName: string;
  email: string;
  orgId: string;
  orgName: string;
  orgSlug: string;
  baseCurrency: string;
  role: Role;
  sessionId: string;
  csrfToken: string;
}

interface OrgMembershipRow {
  org_id: string;
  name: string;
  slug: string;
  base_currency: string;
  role: Role;
}

export async function resolveActorFromToken(token: string | undefined, db: Db = getDb()) {
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  const session = await db.prepare(`SELECT s.id AS session_id, s.csrf_token, s.expires_at, s.active_org_id, s.revoked_at,
          u.id AS user_id, u.name AS user_name, u.email, u.disabled_at
   FROM sessions s JOIN users u ON u.id = s.user_id
   WHERE s.token_hash = ?`).get(tokenHash) as SessionRow | undefined;
  if (!session) return null;
  if (session.revoked_at) return null;
  if (session.disabled_at) return null;
  if (Date.parse(session.expires_at) <= Date.now()) return null;

  const memberships = await db.prepare(`SELECT m.org_id, o.name, o.slug, o.base_currency, m.role
   FROM memberships m JOIN organizations o ON o.id = m.org_id
   WHERE m.user_id = ? AND o.archived_at IS NULL
   ORDER BY m.created_at ASC`).all(session.user_id) as OrgMembershipRow[];
  if (memberships.length === 0) return null;

  let membership = memberships.find((m) => m.org_id === session.active_org_id);
  if (!membership) {
    membership = memberships[0];
    await db.prepare("UPDATE sessions SET active_org_id = ? WHERE id = ?").run(membership.org_id,
    session.session_id,);
  }

  const lastSeen = await db.prepare("SELECT last_seen_at FROM sessions WHERE id = ?").get(session.session_id) as { last_seen_at: string };
  if (Date.now() - Date.parse(lastSeen.last_seen_at) > 5 * 60 * 1000) {
    await db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(nowIso(),
    session.session_id,);
  }

  return {
    userId: session.user_id,
    userName: session.user_name,
    email: session.email,
    orgId: membership.org_id,
    orgName: membership.name,
    orgSlug: membership.slug,
    baseCurrency: membership.base_currency,
    role: membership.role,
    sessionId: session.session_id,
    csrfToken: session.csrf_token,
  };
}

export async function resolveActorFromRequest(req: NextRequest) {
  const cookieHeader = req.headers.get("cookie") ?? "";
  const match = /(?:^|;\s*)ledger_session=([^;]+)/.exec(cookieHeader);
  const token = match ? decodeURIComponent(match[1]) : undefined;
  return resolveActorFromToken(token);
}

export async function getPageActor() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  return resolveActorFromToken(token);
}

export async function requirePageActor() {
  const actor = await getPageActor();
  if (!actor) throw unauthorized();
  return actor;
}

export function requireCapability(actor: Actor, capability: Capability): void {
  requireActorCapability(actor as ServiceActor, capability);
}

export interface LoginResult {
  token: string;
  csrfToken: string;
  actor: Actor;
  cookie: string;
  csrfCookie: string;
}

export async function login(
  email: string,
  password: string,
  meta: { ip?: string | null; userAgent?: string | null } = {},
) {
  const db = getDb();
  const user = await db.prepare("SELECT id, email, name, password_hash, disabled_at FROM users WHERE email = ?").get(email.trim().toLowerCase()) as
    | { id: string; email: string; name: string; password_hash: string; disabled_at: string | null }
    | undefined;
  if (!user) {
    burnPasswordCheck(password);
    throw new AppError("unauthorized", 401, "Invalid email or password");
  }
  if (!verifyPassword(password, user.password_hash)) {
    throw new AppError("unauthorized", 401, "Invalid email or password");
  }
  if (user.disabled_at) {
    throw new AppError("unauthorized", 401, "This account is disabled");
  }
  const membership = await db.prepare(`SELECT m.org_id FROM memberships m JOIN organizations o ON o.id = m.org_id
   WHERE m.user_id = ? AND o.archived_at IS NULL ORDER BY m.created_at ASC LIMIT 1`).get(user.id) as { org_id: string } | undefined;
  if (!membership) {
    throw new AppError("forbidden", 403, "Your account is not a member of any organization");
  }

  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const sessionId = newId("ses");
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  await transaction(async () => {
    await db.prepare(`INSERT INTO sessions
      (id, user_id, token_hash, csrf_token, active_org_id, created_at, expires_at, last_seen_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(sessionId,
    user.id,
    sha256Hex(token),
    csrfToken,
    membership.org_id,
    createdAt,
    expiresAt,
    createdAt,
    meta.ip ?? null,
    meta.userAgent ?? null,);
    await db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(createdAt, user.id);
    await db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL AND last_seen_at < ?").run(createdAt, user.id, sessionId, new Date(Date.now() - 30 * 86400_000).toISOString());
  });

  const actor = await resolveActorFromToken(token);
  if (!actor) throw new AppError("internal_error", 500, "Failed to establish session");

  return {
    token,
    csrfToken,
    actor,
    cookie: sessionCookie(token),
    csrfCookie: csrfCookie(csrfToken),
  };
}

export async function logout(req: NextRequest) {
  const actor = await resolveActorFromRequest(req);
  if (actor) {
    await getDb().prepare("UPDATE sessions SET revoked_at = ? WHERE id = ?").run(nowIso(), actor.sessionId);
  }
  return clearSessionCookie();
}

export async function switchOrg(actor: Actor, orgId: string) {
  const db = getDb();
  const membership = await db.prepare("SELECT role FROM memberships WHERE user_id = ? AND org_id = ?").get(actor.userId, orgId) as { role: Role } | undefined;
  if (!membership) throw new AppError("forbidden", 403, "You are not a member of that organization");
  await db.prepare("UPDATE sessions SET active_org_id = ? WHERE id = ?").run(orgId, actor.sessionId);
}

function secureFlag(): string {
  return process.env.NODE_ENV === "production" ? "; Secure" : "";
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secureFlag()}`;
}

export function csrfCookie(token: string): string {
  return `${CSRF_COOKIE}=${encodeURIComponent(token)}; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secureFlag()}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag()}`;
}

export function clearCsrfCookie(): string {
  return `${CSRF_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0${secureFlag()}`;
}
