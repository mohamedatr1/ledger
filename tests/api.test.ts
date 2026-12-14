import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db";
import { resetRateLimits } from "@/server/http";
import { createOrganization } from "@/server/orgs";
import {
  addMembership,
  bootstrap,
  createTestCustomer,
  createTestInvoice,
  createTestUser,
  TEST_PASSWORD,
  type Bootstrap,
} from "./helpers";
import { POST as loginRoute } from "@/app/api/v1/auth/login/route";
import { GET as meRoute } from "@/app/api/v1/auth/me/route";
import { POST as logoutRoute } from "@/app/api/v1/auth/logout/route";
import { GET as customersGet, POST as customersPost } from "@/app/api/v1/customers/route";
import { GET as invoicesGet } from "@/app/api/v1/invoices/route";
import { GET as invoiceGet } from "@/app/api/v1/invoices/[id]/route";
import { POST as paymentsPost, GET as paymentsGet } from "@/app/api/v1/payments/route";
import { GET as healthGet } from "@/app/api/health/route";
import { POST as webhookPost } from "@/app/api/v1/webhooks/payments/[orgSlug]/route";
import { POST as invoicesPost } from "@/app/api/v1/invoices/route";
import { GET as reportsGet } from "@/app/api/v1/reports/[key]/route";
import { GET as settingsGet } from "@/app/api/v1/settings/route";

let ctx: Bootstrap;

beforeEach(async () => {
  resetRateLimits();
  ctx = await bootstrap("owner");
});
afterAll(async () => await closeDb());

function request(
  pathname: string,
  options: { method?: string; body?: unknown; cookie?: string; csrf?: string; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.cookie) headers.cookie = options.cookie;
  if (options.csrf) headers["x-csrf-token"] = options.csrf;
  return new NextRequest(`http://localhost${pathname}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

async function loginAs(email: string, password = TEST_PASSWORD) {
  const res = await loginRoute(
    request("/api/v1/auth/login", {
      method: "POST",
      body: { email, password },
      headers: { "x-forwarded-for": "203.0.113.10" },
    }),
    { params: Promise.resolve({}) },
  );
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
  const payload = await res.json();
  return { res, status: res.status, cookie, csrf: payload?.data?.csrfToken as string | undefined, payload };
}

describe("HTTP API", () => {
  it("reports health with database integrity details", async () => {
    const res = await healthGet(request("/api/health"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.database.integrity).toBe("ok");
  });

  it("authenticates, returns the session context and supports logout", async () => {
    const login = await loginAs(ctx.user.email);
    expect(login.status).toBe(200);
    expect(login.cookie).toContain("ledger_session=");
    expect(login.csrf).toBeTruthy();

    const me = await meRoute(request("/api/v1/auth/me", { cookie: login.cookie }), {
      params: Promise.resolve({}),
    });
    expect(me.status).toBe(200);
    const meBody = await me.json();
    expect(meBody.data.user.email).toBe(ctx.user.email);
    expect(meBody.data.organization.id).toBe(ctx.organization.id);

    const logout = await logoutRoute(
      request("/api/v1/auth/logout", { method: "POST", cookie: login.cookie, csrf: login.csrf, body: {} }),
      { params: Promise.resolve({}) },
    );
    expect(logout.status).toBe(200);
    const after = await meRoute(request("/api/v1/auth/me", { cookie: login.cookie }), {
      params: Promise.resolve({}),
    });
    expect(after.status).toBe(401);
  });

  it("rejects bad credentials with a generic error", async () => {
    const res = await loginAs(ctx.user.email, "wrong-password");
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.payload)).not.toMatch(/user not found/i);
  });

  it("requires a valid CSRF token for mutations", async () => {
    const login = await loginAs(ctx.user.email);
    const noToken = await customersPost(
      request("/api/v1/customers", {
        method: "POST",
        body: { name: "No CSRF" },
        cookie: login.cookie,
      }),
      { params: Promise.resolve({}) },
    );
    expect(noToken.status).toBe(403);

    const badToken = await customersPost(
      request("/api/v1/customers", {
        method: "POST",
        body: { name: "Bad CSRF" },
        cookie: login.cookie,
        csrf: "not-the-token",
      }),
      { params: Promise.resolve({}) },
    );
    expect(badToken.status).toBe(403);

    const good = await customersPost(
      request("/api/v1/customers", {
        method: "POST",
        body: { name: "API Customer", email: "api@example.test" },
        cookie: login.cookie,
        csrf: login.csrf,
      }),
      { params: Promise.resolve({}) },
    );
    expect(good.status).toBe(201);
    const body = await good.json();
    expect(body.data.name).toBe("API Customer");

    const list = await customersGet(request("/api/v1/customers?q=API", { cookie: login.cookie }), {
      params: Promise.resolve({}),
    });
    expect(list.status).toBe(200);
    const listBody = await list.json();
    expect(listBody.data).toHaveLength(1);
    expect(listBody.meta.total).toBe(1);
  });

  it("enforces role capabilities on the server", async () => {
    const viewer = await createTestUser(ctx.db, "Viewer User");
    await addMembership(ctx.db, ctx.organization.id, viewer.id, "viewer");
    const login = await loginAs(viewer.email);
    expect(login.status).toBe(200);

    const denied = await customersPost(
      request("/api/v1/customers", {
        method: "POST",
        body: { name: "Viewer Attempt" },
        cookie: login.cookie,
        csrf: login.csrf,
      }),
      { params: Promise.resolve({}) },
    );
    expect(denied.status).toBe(403);
    const deniedJson = await denied.json();
    expect(deniedJson.error.code).toBe("forbidden");

    const allowed = await customersGet(request("/api/v1/customers", { cookie: login.cookie }), {
      params: Promise.resolve({}),
    });
    expect(allowed.status).toBe(200);
  });

  it("keeps analyst and viewer roles away from posting and ledger data", async () => {
    const analyst = await createTestUser(ctx.db, "Analyst User");
    await addMembership(ctx.db, ctx.organization.id, analyst.id, "analyst");
    const login = await loginAs(analyst.email);

    const invoiceAttempt = await invoicesPost(
      request("/api/v1/invoices", {
        method: "POST",
        body: {},
        cookie: login.cookie,
        csrf: login.csrf,
      }),
      { params: Promise.resolve({}) },
    );
    expect(invoiceAttempt.status).toBe(403);

    const trial = await reportsGet(
      request("/api/v1/reports/trial-balance", { cookie: login.cookie }),
      { params: Promise.resolve({ key: "trial-balance" }) },
    );
    expect(trial.status).toBe(403);

    const settings = await settingsGet(request("/api/v1/settings", { cookie: login.cookie }), {
      params: Promise.resolve({}),
    });
    const body = await settings.json();
    expect(settings.status).toBe(200);
    expect(body.data.accounts).toEqual([]);
    expect(body.data.organization.webhook_secret).toBeUndefined();
  });

  it("returns 404 for another organization's invoice", async () => {
    const customer = await createTestCustomer(ctx.actor);
    const invoice = await createTestInvoice(ctx.actor, { customer, amount: 12_000 });

    const otherUser = await createTestUser(ctx.db, "Tenant B");
    const otherOrg = await createOrganization(
      { name: "Tenant B Org", baseCurrency: "USD" },
      otherUser.id,
      otherUser.name,
    );
    const login = await loginAs(otherUser.email);
    const res = await invoiceGet(
      request(`/api/v1/invoices/${invoice.id}`, { cookie: login.cookie }),
      { params: Promise.resolve({ id: invoice.id }) },
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.message).toMatch(/not found/i);

    const list = await invoicesGet(request("/api/v1/invoices", { cookie: login.cookie }), {
      params: Promise.resolve({}),
    });
    const listBody = await list.json();
    expect(listBody.data).toHaveLength(0);
    expect(otherOrg.id).not.toBe(ctx.organization.id);
  });

  it("prevents switching to an organization without membership", async () => {
    const otherUser = await createTestUser(ctx.db, "Separate Owner");
    const otherOrg = await createOrganization(
      { name: "Separate Org", baseCurrency: "USD" },
      otherUser.id,
      otherUser.name,
    );
    const login = await loginAs(ctx.user.email);
    const { POST: switchOrg } = await import("@/app/api/v1/session/org/route");
    const res = await switchOrg(
      request("/api/v1/session/org", {
        method: "POST",
        body: { orgId: otherOrg.id },
        cookie: login.cookie,
        csrf: login.csrf,
      }),
      { params: Promise.resolve({}) },
    );
    expect(res.status).toBe(403);
  });

  it("validates money precision and idempotency over HTTP", async () => {
    const login = await loginAs(ctx.user.email);
    const bad = await paymentsPost(
      request("/api/v1/payments", {
        method: "POST",
        body: { amount: "1.005", method: "cash" },
        cookie: login.cookie,
        csrf: login.csrf,
      }),
      { params: Promise.resolve({}) },
    );
    expect(bad.status).toBe(422);

    const body = {
      amount: "42.50",
      method: "cash",
      reference: "HTTP-IDEM",
      idempotencyKey: "http-idem-key-1",
    };
    const first = await paymentsPost(
      request("/api/v1/payments", { method: "POST", body, cookie: login.cookie, csrf: login.csrf }),
      { params: Promise.resolve({}) },
    );
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    const second = await paymentsPost(
      request("/api/v1/payments", { method: "POST", body, cookie: login.cookie, csrf: login.csrf }),
      { params: Promise.resolve({}) },
    );
    expect(second.status).toBe(200);
    const secondBody = await second.json();
    expect(secondBody.data.paymentId).toBe(firstBody.data.paymentId);
    expect(secondBody.data.duplicate).toBe(true);

    const list = await paymentsGet(request("/api/v1/payments", { cookie: login.cookie }), {
      params: Promise.resolve({}),
    });
    const listBody = await list.json();
    expect(listBody.data).toHaveLength(1);
  });

  it("processes signed webhooks exactly once and rejects invalid signatures", async () => {
    const payload = {
      eventId: "evt_test_1",
      type: "payment.succeeded",
      provider: "sandboxpay",
      data: {
        transactionId: "txn_test_1",
        amount: "75.25",
        currency: "USD",
        method: "card",
        reference: "WEBHOOK-1",
        receivedAt: "2026-03-01",
      },
    };
    const raw = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", ctx.organization.webhook_secret)
      .update(`${timestamp}.${ctx.organization.slug}.${raw}`)
      .digest("hex");

    const makeWebhook = (sig: string) =>
      new NextRequest(`http://localhost/api/v1/webhooks/payments/${ctx.organization.slug}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ledger-signature": `v1=${sig}`,
          "x-ledger-timestamp": timestamp,
        },
        body: raw,
      });

    const invalid = await webhookPost(makeWebhook("00".repeat(32)), {
      params: Promise.resolve({ orgSlug: ctx.organization.slug }),
    });
    expect(invalid.status).toBe(401);

    const first = await webhookPost(makeWebhook(signature), {
      params: Promise.resolve({ orgSlug: ctx.organization.slug }),
    });
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.data.duplicate).toBe(false);

    const second = await webhookPost(makeWebhook(signature), {
      params: Promise.resolve({ orgSlug: ctx.organization.slug }),
    });
    expect(second.status).toBe(200);
    const secondBody = await second.json();
    expect(secondBody.data.duplicate).toBe(true);

    // The same event id under another provider is still a replay: the dedupe
    // key is organization + event id, not a client-selected provider.
    const payloadB = { ...payload, provider: "anotherpay", data: { ...payload.data, transactionId: "txn_test_2" } };
    const rawB = JSON.stringify(payloadB);
    const sigB = createHmac("sha256", ctx.organization.webhook_secret)
      .update(`${timestamp}.${ctx.organization.slug}.${rawB}`)
      .digest("hex");
    const replayAcrossProvider = await webhookPost(
      new NextRequest(`http://localhost/api/v1/webhooks/payments/${ctx.organization.slug}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ledger-signature": `v1=${sigB}`,
          "x-ledger-timestamp": timestamp,
        },
        body: rawB,
      }),
      { params: Promise.resolve({ orgSlug: ctx.organization.slug }) },
    );
    expect(replayAcrossProvider.status).toBe(200);
    expect((await replayAcrossProvider.json()).data.duplicate).toBe(true);

    const payments = await ctx.db
      .prepare("SELECT COUNT(*) AS c FROM payments WHERE org_id = ?")
      .get(ctx.organization.id) as { c: number };
    expect(payments.c).toBe(1);
  });

  it("scopes webhook signatures per organization and hides the secret from viewers", async () => {
    const otherUser = await createTestUser(ctx.db, "Webhook Tenant");
    const otherOrg = await createOrganization(
      { name: "Webhook Other Org", baseCurrency: "USD" },
      otherUser.id,
      otherUser.name,
    );
    const payload = {
      eventId: "evt_cross_1",
      type: "payment.succeeded",
      provider: "sandboxpay",
      data: { transactionId: "txn_cross", amount: "10.00", currency: "USD", method: "card" },
    };
    const raw = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const wrongSignature = createHmac("sha256", otherOrg.webhook_secret)
      .update(`${timestamp}.${ctx.organization.slug}.${raw}`)
      .digest("hex");
    const res = await webhookPost(
      new NextRequest(`http://localhost/api/v1/webhooks/payments/${ctx.organization.slug}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ledger-signature": `v1=${wrongSignature}`,
          "x-ledger-timestamp": timestamp,
        },
        body: raw,
      }),
      { params: Promise.resolve({ orgSlug: ctx.organization.slug }) },
    );
    expect(res.status).toBe(401);

    const ownerLogin = await loginAs(ctx.user.email);
    const ownerSettings = await import("@/app/api/v1/settings/route");
    const ownerRes = await ownerSettings.GET(request("/api/v1/settings", { cookie: ownerLogin.cookie }), {
      params: Promise.resolve({}),
    });
    const ownerBody = await ownerRes.json();
    expect(typeof ownerBody.data.organization.webhook_secret).toBe("string");

    const viewer = await createTestUser(ctx.db, "Settings Viewer");
    await addMembership(ctx.db, ctx.organization.id, viewer.id, "viewer");
    const viewerLogin = await loginAs(viewer.email);
    const viewerRes = await ownerSettings.GET(request("/api/v1/settings", { cookie: viewerLogin.cookie }), {
      params: Promise.resolve({}),
    });
    const viewerBody = await viewerRes.json();
    expect(viewerBody.data.organization.webhook_secret).toBeUndefined();
  });

  it("rate-limits authentication attempts", async () => {
    for (let i = 0; i < 10; i += 1) {
      await loginAs(ctx.user.email, "bad-password");
    }
    const blocked = await loginAs(ctx.user.email, "bad-password");
    expect(blocked.status).toBe(429);
  });
});
