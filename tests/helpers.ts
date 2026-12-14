import { closeDb, ensureMigrations, getDb, type Db } from "@/db";
import { hashPassword } from "@/lib/password";
import { newId } from "@/lib/ids";
import type { Role } from "@/lib/rbac";
import type { ServiceActor } from "@/lib/actor";
import { createOrganization, type OrganizationRow } from "@/server/orgs";
import { createCustomer, type CustomerRow } from "@/server/customers";
import { createInvoice } from "@/server/invoices";

export const TEST_PASSWORD = "test-password-2026";

/** Tests share one migrated PostgreSQL database; truncate data per test. */
export async function freshDb(): Promise<Db> {
  await ensureMigrations();
  const db = getDb();
  const tables = await db
    .prepare(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'",
    )
    .all<{ tablename: string }>();
  if (tables.length > 0) {
    const list = tables.map((t) => `"${t.tablename.replace(/"/g, '""')}"`).join(", ");
    await db.exec(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
  }
  return db;
}

export interface TestUser {
  id: string;
  name: string;
  email: string;
}

export async function createTestUser(db: Db, name = "Test User"): Promise<TestUser> {
  const id = newId("usr");
  const email = `${id}@example.test`;
  await db
    .prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, email, name, hashPassword(TEST_PASSWORD), new Date().toISOString());
  return { id, name, email };
}

export async function addMembership(
  db: Db,
  orgId: string,
  userId: string,
  role: Role,
): Promise<void> {
  await db
    .prepare("INSERT INTO memberships (id, org_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(newId("mem"), orgId, userId, role, new Date().toISOString());
}

export interface Bootstrap {
  db: Db;
  user: TestUser;
  organization: OrganizationRow;
  actor: ServiceActor;
}

export async function bootstrap(role: Role = "owner"): Promise<Bootstrap> {
  const db = await freshDb();
  const user = await createTestUser(db);
  const organization = await createOrganization(
    { name: `Test Org ${newId("x").slice(-6)}`, baseCurrency: "USD" },
    user.id,
    user.name,
  );
  if (role !== "owner") {
    await db
      .prepare("UPDATE memberships SET role = ? WHERE org_id = ? AND user_id = ?")
      .run(role, organization.id, user.id);
  }
  return {
    db,
    user,
    organization,
    actor: { userId: user.id, userName: user.name, orgId: organization.id, role },
  };
}

export async function createTestCustomer(actor: ServiceActor, name = "Acme Customer"): Promise<CustomerRow> {
  return createCustomer(actor, {
    name,
    email: `${newId("mail")}@example.test`,
    externalRef: newId("ref"),
    phone: null,
    billingAddress: null,
    notes: null,
  });
}

export async function createTestInvoice(
  actor: ServiceActor,
  options: { amount?: number; customer?: CustomerRow; status?: "draft" | "issued" } = {},
): Promise<{ id: string; number: string }> {
  const customer = options.customer ?? (await createTestCustomer(actor));
  const today = new Date().toISOString().slice(0, 10);
  const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  return createInvoice(actor, {
    customerId: customer.id,
    issueDate: today,
    dueDate: due,
    status: options.status ?? "issued",
    lines: [
      {
        description: "Test services",
        quantity: 1,
        unitPriceMinor: options.amount ?? 100_000,
      },
    ],
  });
}

export async function closeTestDb(): Promise<void> {
  await closeDb();
}
