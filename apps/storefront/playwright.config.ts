// Playwright E2E config (AG-002-03). Runs against an already running backend
// (:9000) and storefront (:8000); .github/workflows/e2e.yml starts both with
// real Postgres, Redis and the Stripe CLI. Local use: docs/engineering/testing-strategy.md.
import { defineConfig, devices } from "@playwright/test"

const baseURL = process.env.E2E_STOREFRONT_URL ?? "http://localhost:8000"

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./e2e/results/artifacts",
  // One worker: the journeys share one demo backend and Stripe account, and
  // the perf samples must not compete for the 2-core runner.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // No automatic retries: a flaky payment test gets a task, not a retry habit
  // (docs/engineering/ci-cd.md, failure handling).
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [
        ["list"],
        ["github"],
        ["html", { outputFolder: "./e2e/report", open: "never" }],
        ["json", { outputFile: "./e2e/results/report.json" }],
      ]
    : [["list"]],
  use: {
    baseURL,
    // Bounded actions: a missing element fails in 20 s with a clear error
    // instead of eating the whole test timeout.
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // Medusa runs in TEST mode only; checkout.stripe.com is the only
    // third-party page the suite visits.
    locale: "nl-NL",
  },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: /admin-smoke\.spec\.ts/,
    },
    {
      name: "mobile",
      use: { ...devices["Pixel 7"] },
      // self-service.spec.ts: the forms must also work on a phone (AG-016-06).
      testMatch: /(storefront|self-service)\.spec\.ts/,
    },
    {
      // AG-015-34: Medusa admin UI on the backend port; needs the admin served.
      name: "admin",
      use: { ...devices["Desktop Chrome"] },
      testMatch: /admin-smoke\.spec\.ts/,
    },
  ],
})
