import { nowIso, transaction, getDb, type Db } from "@/db";
import { AppError, notFound, validation } from "@/lib/errors";
import { newId, randomToken } from "@/lib/ids";
import type { Role } from "@/lib/rbac";
import { requireCapability, type ServiceActor } from "@/lib/actor";
import { recordAudit } from "@/server/audit";
import { hashPassword } from "@/lib/password";
import { CURRENCIES, isSupportedCurrency } from "@/lib/money";

export const CHART_OF_ACCOUNTS = [
  { code: "1000", name: "Cash and Bank", type: "asset", normal: "debit" },
  { code: "1100", name: "Accounts Receivable", type: "asset", normal: "debit" },
  { code: "2000", name: "Customer Credits", type: "liability", normal: "credit" },
  { code: "2100", name: "Tax Payable", type: "liability", normal: "credit" },
  { code: "3000", name: "Retained Earnings", type: "equity", normal: "credit" },
  { code: "4000", name: "Service Revenue", type: "revenue", normal: "credit" },
  { code: "4900", name: "Sales Adjustments", type: "revenue", normal: "debit" },
  { code: "6000", name: "Bad Debt Expense", type: "expense", normal: "debit" },
] as const;

export const ACCOUNT = {
  cash: "1000",
  receivable: "1100",
  customerCredits: "2000",
  taxPayable: "2100",
  equity: "3000",
  revenue: "4000",
  salesAdjustments: "4900",
  badDebt: "6000",
} as const;

export interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  base_currency: string;
  timezone: string;
  invoice_prefix: string;
  settings_json: string;
  webhook_secret: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface OrgSettings {
  autoReconcileEnabled: boolean;
  dateToleranceDays: number;
  duplicateWindowDays: number;
  autoReconcileMinScore: number;
}

export const DEFAULT_SETTINGS: OrgSettings = {
  autoReconcileEnabled: false,
  dateToleranceDays: 3,
  duplicateWindowDays: 14,
  autoReconcileMinScore: 95,
};

export function parseSettings(raw: string): OrgSettings {
  try {
    const parsed = JSON.parse(raw) as Partial<OrgSettings>;
    return {
      autoReconcileEnabled: Boolean(parsed.autoReconcileEnabled),
      dateToleranceDays: clamp(Number(parsed.dateToleranceDays ?? 3), 0, 30),
      duplicateWindowDays: clamp(Number(parsed.duplicateWindowDays ?? 14), 0, 90),
      autoReconcileMinScore: clamp(Number(parsed.autoReconcileMinScore ?? 95), 80, 100),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "organization";
}

async function uniqueSlug(db: Db, name: string) {
  const base = slugify(name);
  let candidate = base;
  let n = 1;
  while (await db.prepare("SELECT 1 FROM organizations WHERE slug = ?").get(candidate)) {
    n += 1;
    candidate = `${base}-${n}`;
  }
  return candidate;
}

export async function seedChartOfAccounts(db: Db, orgId: string) {
  const stmt = db.prepare(
    `INSERT INTO accounts (id, org_id, code, name, type, normal_balance, is_system, created_at)
     VALUES (?, ?, ?, ?, ?, ?, TRUE, ?)`,
  );
  const now = nowIso();
  for (const account of CHART_OF_ACCOUNTS) {
    await stmt.run(newId("acc"), orgId, account.code, account.name, account.type, account.normal, now);
  }
}

export async function nextSequence(db: Db, orgId: string, key: string) {
  const row = await db.prepare(`INSERT INTO sequences (org_id, key, value) VALUES (?, ?, 1)
   ON CONFLICT(org_id, key) DO UPDATE SET value = sequences.value + 1
   RETURNING value`).get(orgId, key) as { value: number };
  return row.value;
}

export async function createOrganization(
  input: { name: string; baseCurrency: string; timezone?: string; invoicePrefix?: string },
  ownerUserId: string,
  ownerLabel = "System",
) {
  const name = input.name.trim();
  if (name.length < 2) throw validation("Organization name is too short");
  const currency = input.baseCurrency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw validation("Currency must be a 3-letter ISO code");
  if (!isSupportedCurrency(currency)) {
    throw validation(
      `Unsupported functional currency "${currency}". Supported currencies: ${Object.keys(CURRENCIES).join(", ")}`,
    );
  }
  const id = newId("org");
  const now = nowIso();

  return await transaction(async (db) => {
    const slug = await uniqueSlug(db, name);
    await db.prepare(`INSERT INTO organizations
      (id, name, slug, base_currency, timezone, invoice_prefix, webhook_secret, settings_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id,
    name,
    slug,
    currency,
    input.timezone?.trim() || "UTC",
    (input.invoicePrefix?.trim() || "INV").toUpperCase().slice(0, 8),
    randomToken(32),
    JSON.stringify(DEFAULT_SETTINGS),
    now,
    now,);
    await db.prepare("INSERT INTO memberships (id, org_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)").run(newId("mem"), id, ownerUserId, now);
    await seedChartOfAccounts(db, id);
    await db.prepare("INSERT INTO sequences (org_id, key, value) VALUES (?, 'invoice', 0), (?, 'journal', 0)").run(id,
    id,);
    await recordAudit(
      db,
      id,
      { userId: ownerUserId, label: ownerLabel },
      {
        action: "organization.created",
        entityType: "organization",
        entityId: id,
        summary: `Organization "${name}" created`,
        metadata: { baseCurrency: currency },
      },
    );
    return await db.prepare("SELECT * FROM organizations WHERE id = ?").get(id) as OrganizationRow;
  });
}

export async function rotateWebhookSecret(actor: ServiceActor) {
  requireCapability(actor, "org:manage");
  return await transaction(async (db) => {
    const secret = randomToken(32);
    await db.prepare("UPDATE organizations SET webhook_secret = ?, updated_at = ? WHERE id = ?").run(secret,
    nowIso(),
    actor.orgId,);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "organization.webhook_secret_rotated",
      entityType: "organization",
      entityId: actor.orgId,
      summary: "Provider webhook signing secret rotated",
    });
    return secret;
  });
}

export async function listOrganizationsForUser(userId: string) {
  return await getDb().prepare(`SELECT o.*, m.role,
          (SELECT COUNT(*) FROM memberships m2 WHERE m2.org_id = o.id) AS member_count
   FROM organizations o JOIN memberships m ON m.org_id = o.id
   WHERE m.user_id = ? AND o.archived_at IS NULL
   ORDER BY o.name`).all(userId) as Array<OrganizationRow & { role: Role; member_count: number }>;
}

export async function getOrganization(actor: ServiceActor) {
  const org = await getDb().prepare("SELECT * FROM organizations WHERE id = ?").get(actor.orgId) as
    | OrganizationRow
    | undefined;
  if (!org) throw notFound("Organization");
  return org;
}

export async function updateOrganization(
  actor: ServiceActor,
  input: { name?: string; timezone?: string; invoicePrefix?: string; settings?: Partial<OrgSettings> },
) {
  requireCapability(actor, "org:manage");
  return await transaction(async (db) => {
    const org = await db.prepare("SELECT * FROM organizations WHERE id = ?").get(actor.orgId) as
      | OrganizationRow
      | undefined;
    if (!org) throw notFound("Organization");
    const settings = { ...parseSettings(org.settings_json), ...(input.settings ?? {}) };
    const name = input.name?.trim() ?? org.name;
    if (name.length < 2) throw validation("Organization name is too short");
    const prefix = (input.invoicePrefix ?? org.invoice_prefix).toUpperCase().slice(0, 8);
    if (!/^[A-Z0-9-]{1,8}$/.test(prefix)) throw validation("Invoice prefix must be 1-8 letters/numbers");
    await db.prepare(`UPDATE organizations SET name = ?, timezone = ?, invoice_prefix = ?, settings_json = ?, updated_at = ?
     WHERE id = ?`).run(name,
    input.timezone?.trim() || org.timezone,
    prefix,
    JSON.stringify(settings),
    nowIso(),
    actor.orgId,);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "organization.updated",
      entityType: "organization",
      entityId: actor.orgId,
      summary: "Organization settings updated",
      metadata: { name, prefix, settings },
    });
    return await db.prepare("SELECT * FROM organizations WHERE id = ?").get(actor.orgId) as OrganizationRow;
  });
}

export interface MemberRow {
  id: string;
  user_id: string;
  name: string;
  email: string;
  role: Role;
  created_at: string;
  last_login_at: string | null;
  disabled_at: string | null;
}

export async function listMembers(actor: ServiceActor) {
  return await getDb().prepare(`SELECT m.id, u.id AS user_id, u.name, u.email, m.role, m.created_at, u.last_login_at, u.disabled_at
   FROM memberships m JOIN users u ON u.id = m.user_id
   WHERE m.org_id = ? ORDER BY m.created_at`).all(actor.orgId) as MemberRow[];
}

export async function inviteMember(
  actor: ServiceActor,
  input: { email: string; name: string; password?: string; role: Role },
) {
  requireCapability(actor, "members:manage");
  const email = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw validation("Enter a valid email address");
  if (input.role === "owner" && actor.role !== "owner") {
    throw new AppError("forbidden", 403, "Only an owner can grant the owner role");
  }
  return await transaction(async (db) => {
    let user = await db.prepare("SELECT id FROM users WHERE email = ?").get(email) as
      | { id: string }
      | undefined;
    let created = false;
    if (!user) {
      if (!input.password) throw validation("A password is required for a new user");
      const id = newId("usr");
      await db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(id, email, input.name.trim() || email, hashPassword(input.password), nowIso());
      user = { id };
      created = true;
    }
    const existing = await db.prepare("SELECT 1 FROM memberships WHERE org_id = ? AND user_id = ?").get(actor.orgId, user.id);
    if (existing) throw new AppError("conflict", 409, "That user is already a member");
    await db.prepare("INSERT INTO memberships (id, org_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)").run(newId("mem"), actor.orgId, user.id, input.role, nowIso());
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "member.invited",
      entityType: "membership",
      entityId: user!.id,
      summary: `${email} added as ${input.role}`,
      metadata: { role: input.role },
    });
    return { userId: user!.id, created };
  });
}

export async function changeMemberRole(actor: ServiceActor, userId: string, role: Role) {
  requireCapability(actor, "members:manage");
  if (role === "owner" && actor.role !== "owner") {
    throw new AppError("forbidden", 403, "Only an owner can grant the owner role");
  }
  await transaction(async (db) => {
    const target = await db.prepare("SELECT role FROM memberships WHERE org_id = ? AND user_id = ?").get(actor.orgId, userId) as { role: Role } | undefined;
    if (!target) throw notFound("Member");
    if (target.role === "owner" && actor.role !== "owner") {
      throw new AppError("forbidden", 403, "Only an owner can change an owner's role");
    }
    if (target.role === "owner" && role !== "owner") {
      const owners = await db.prepare("SELECT COUNT(*) AS c FROM memberships WHERE org_id = ? AND role = 'owner'").get(actor.orgId) as { c: number };
      if (owners.c <= 1) throw new AppError("conflict", 409, "An organization must keep at least one owner");
    }
    await db.prepare("UPDATE memberships SET role = ? WHERE org_id = ? AND user_id = ?").run(role,
    actor.orgId,
    userId,);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "member.role_changed",
      entityType: "membership",
      entityId: userId,
      summary: `Member role changed to ${role}`,
      metadata: { role },
    });
  });
}

export async function removeMember(actor: ServiceActor, userId: string) {
  requireCapability(actor, "members:manage");
  await transaction(async (db) => {
    const target = await db.prepare("SELECT role FROM memberships WHERE org_id = ? AND user_id = ?").get(actor.orgId, userId) as { role: Role } | undefined;
    if (!target) throw notFound("Member");
    if (target.role === "owner" && actor.role !== "owner") {
      throw new AppError("forbidden", 403, "Only an owner can remove an owner");
    }
    if (target.role === "owner") {
      const owners = await db.prepare("SELECT COUNT(*) AS c FROM memberships WHERE org_id = ? AND role = 'owner'").get(actor.orgId) as { c: number };
      if (owners.c <= 1) throw new AppError("conflict", 409, "An organization must keep at least one owner");
    }
    await db.prepare("DELETE FROM memberships WHERE org_id = ? AND user_id = ?").run(actor.orgId, userId);
    await recordAudit(db, actor.orgId, { userId: actor.userId, label: actor.userName }, {
      action: "member.removed",
      entityType: "membership",
      entityId: userId,
      summary: "Member removed from organization",
    });
  });
}

export async function listAccounts(actor: ServiceActor) {
  return await getDb().prepare(`SELECT account_id, code, name, type, normal_balance, debit_minor, credit_minor, signed_balance_minor
   FROM v_account_balances WHERE org_id = ? ORDER BY code`).all(actor.orgId) as Array<{
    account_id: string;
    code: string;
    name: string;
    type: string;
    normal_balance: string;
    debit_minor: number;
    credit_minor: number;
    signed_balance_minor: number;
  }>;
}

