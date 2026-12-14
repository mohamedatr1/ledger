import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

let northwindInvoiceId = "";
let northwindCustomerId = "";

const PASSWORD = "ledger-demo-2026";

async function login(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("The state of the books");
}

test("unauthenticated visitors are redirected and the seeded overview is real", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await login(page, "ada@northwind.test");

  await expect(page.getByText("Collected · last 30 days")).toBeVisible();
  await expect(page.getByText("Outstanding receivables")).toBeVisible();
  await expect(page.getByText("Reconciliation health")).toBeVisible();
  await expect(page.getByRole("link", { name: "Review reconciliation" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");

  // Skip link is the first focusable element and targets the main region.
  await page.keyboard.press("Tab");
  const active = await page.evaluate(() => document.activeElement?.textContent ?? "");
  expect(active).toContain("Skip to main content");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main-content$/);

  expect(errors).toEqual([]);
});

test("creates a customer, issues an invoice, records and applies a payment", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  await login(page, "ada@northwind.test");

  await page.goto("/customers/new");
  await page.getByLabel("Customer name").fill("E2E Holdings");
  await page.getByLabel("Billing email").fill("finance@e2e-holdings.test");
  await page.getByLabel("External reference").fill("E2E-CUS-1");
  await page.getByRole("button", { name: "Create customer" }).click();
  await page.waitForURL(/\/customers\/cus_/);
  northwindCustomerId = page.url().split("/").pop()!;
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("E2E Holdings");

  await page.getByRole("link", { name: "New invoice" }).click();
  await page.waitForURL(/\/invoices\/new/);
  await expect(page.locator("#customerId")).toHaveValue(northwindCustomerId);
  await page.getByLabel("Line 1 description").fill("Implementation services");
  await page.getByLabel("Line 1 quantity").fill("2");
  await page.getByLabel("Line 1 unit price").fill("500.00");
  await page.getByLabel("Tax rate (%)").fill("8");
  await expect(page.getByText("1,080.00 USD")).toBeVisible();
  await page.getByRole("button", { name: "Create and post invoice" }).click();
  await page.waitForURL(/\/invoices\/inv_/);
  northwindInvoiceId = page.url().split("/").pop()!;
  await expect(page.getByText("JE-")).toBeVisible();
  await expect(page.getByText("1,080.00").first()).toBeVisible();

  await page.goto(`/payments/new?customerId=${northwindCustomerId}`);
  await page.getByLabel("Amount (USD)").fill("1080.00");
  await page.getByLabel("Payment reference").fill("E2E-PAY-1");
  await page.getByRole("button", { name: "Record payment" }).click();
  await page.waitForURL(/\/payments\/pay_/);
  await expect(page.getByText("Unapplied", { exact: true }).first()).toBeVisible();

  await page.getByLabel("Open invoice").selectOption({ value: northwindInvoiceId });
  await expect(page.locator("#allocate-amount")).toHaveValue("1080.00");
  await page.getByRole("button", { name: "Apply to invoice" }).click();
  await expect(page.getByText("Payment applied to the invoice.")).toBeVisible();

  await page.goto(`/invoices/${northwindInvoiceId}`);
  await expect(page.getByText("Invoice is settled in full.")).toBeVisible();
  await expect(page.locator(".badge").filter({ hasText: /^paid$/i }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ledger trace" })).toBeVisible();
});

test("imports a statement with preview and reconciles an exact candidate", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  await login(page, "ada@northwind.test");

  const reference = "E2E-RECON-321";
  await page.goto("/payments/new");
  await page.getByLabel("Amount (USD)").fill("321.00");
  await page.getByLabel("Payment reference").fill(reference);
  await page.getByRole("button", { name: "Record payment" }).click();
  await page.waitForURL(/\/payments\/pay_/);

  const today = new Date().toISOString().slice(0, 10);
  const csv = [
    "Date,Description,Amount,Reference,Counterparty",
    `${today},"Reconciliation deposit",321.00,${reference},E2E Counterparty`,
  ].join("\n");

  await page.goto("/imports/new");
  await page.locator("#statement-file").setInputFiles({
    name: "e2e-statement.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv, "utf8"),
  });
  await page.getByRole("button", { name: "Upload and parse" }).click();
  await page.waitForURL(/\/imports\/imp_/);
  await expect(page.getByText(/preview ready/i).first()).toBeVisible();
  await expect(page.getByText("Reconciliation deposit")).toBeVisible();

  await page.getByRole("button", { name: "Confirm import" }).click();
  await page.waitForURL(/confirmed=1/);
  await expect(page.getByText(/Import confirmed\./)).toBeVisible();

  await page.getByRole("link", { name: "Reconcile these transactions" }).click();
  await page.waitForURL(/\/reconciliation\?importId=/);
  await expect(page.getByRole("heading", { name: "Reconciliation workbench" })).toBeVisible();

  const candidate = page.locator(".candidate").first();
  await expect(candidate).toBeVisible();
  await candidate.getByRole("checkbox").check();
  const confirmButton = page.getByRole("button", { name: "Confirm reconciliation" });
  await expect(confirmButton).toBeEnabled();
  await confirmButton.click();
  await expect(page.getByRole("heading", { name: "Reconciled" })).toBeVisible();
  await expect(page.getByText(/single match · score \d+/)).toBeVisible();
});

test("moves an exception through review and records the history", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  await login(page, "ada@northwind.test");

  await page.goto("/exceptions");
  await page.getByRole("link", { name: "Card settlement batch requires review" }).click();
  await page.waitForURL(/\/exceptions\/exc_/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Card settlement batch");

  await page.locator("#comment-body").fill("Reviewed candidate list; requesting remittance advice.");
  await page.getByRole("button", { name: "Add comment" }).click();
  await expect(page.getByText("Comment added.")).toBeVisible();
  await expect(page.getByText("requesting remittance advice")).toBeVisible();

  await page.getByLabel("Status").selectOption("in_review");
  await page.getByRole("button", { name: "Save update" }).click();
  await expect(page.getByText("Exception updated.")).toBeVisible();
  await expect(page.getByText("Status changed from open to in_review")).toBeVisible();
});

test("reports, audit chain and settings are computed from persisted data", async ({ page }) => {
  await login(page, "ada@northwind.test");

  await page.goto("/reports?report=trial-balance");
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible();
  await expect(page.getByText("debits equal credits")).toBeVisible();
  await expect(page.getByText("Accounts Receivable")).toBeVisible();

  await page.goto("/reports?report=collections");
  await expect(page.getByText("Collections by day")).toBeVisible();

  await page.goto("/audit");
  await expect(page.getByText(/chain verified/)).toBeVisible();
  await expect(page.getByText("payment.allocated").first()).toBeVisible();

  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByText("Members & roles")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Chart of accounts" })).toBeVisible();
  await expect(page.getByText("/api/v1/webhooks/payments/northwind-studio")).toBeVisible();
});

test("viewer is read-only and another tenant cannot read Northwind data", async ({ browser }) => {
  const viewerContext = await browser.newContext();
  const viewer = await viewerContext.newPage();
  await login(viewer, "tom@northwind.test");
  await viewer.goto("/payments/new");
  await expect(viewer.getByText("Your role cannot record payments.")).toBeVisible();
  await viewer.goto("/settings");
  const viewerHtml = await viewer.content();
  expect(viewerHtml).not.toContain("webhook_secret");
  expect(viewerHtml).not.toContain("Chart of accounts");
  await viewerContext.close();

  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await login(other, "sofia@harbor.test");
  await other.goto("/customers");
  await expect(other.getByText("Portside Foods")).toBeVisible();
  await expect(other.getByText("Meridian Health")).toHaveCount(0);

  const invoiceResponse = await other.request.get(`/api/v1/invoices/${northwindInvoiceId}`);
  expect(invoiceResponse.status()).toBe(404);
  const customerList = await other.request.get("/api/v1/customers");
  expect(customerList.status()).toBe(200);
  const payload = await customerList.json();
  expect(payload.data.every((c: { name: string }) => c.name !== "E2E Holdings")).toBe(true);
  await otherContext.close();
});

test("responsive layout remains usable on a narrow viewport", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await login(page, "ada@northwind.test");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.goto("/customers");
  await expect(page.getByRole("heading", { name: "Customers" })).toBeVisible();
  await expect(page.locator("table.data")).toBeVisible();
  await context.close();
});
