import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 } },
    },
  ],
  webServer: {
    command: "npm run e2e:serve",
    url: "http://127.0.0.1:3100/api/health",
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      DATABASE_URL:
        process.env.E2E_DATABASE_URL || "postgresql://postgres@127.0.0.1:55432/ledger_e2e",
      LEDGER_AUDIT_KEY: "e2e-audit-key",
      LEDGER_DEMO_MODE: "true",
      LEDGER_INTERNAL_TOKEN: "e2e-internal-token",
    },
  },
});
