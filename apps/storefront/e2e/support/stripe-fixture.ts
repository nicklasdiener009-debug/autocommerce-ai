// Control client for the Stripe stand-in of the "e2e-stripe-mock" CI job
// (apps/backend/integration-tests/fixtures/run-stripe-fixture.ts, B122-07).
// No Stripe, no secrets: the backend talks to a local fixture, and this file
// plays the customer's payment against it.
import type { Page } from "@playwright/test"

export const STRIPE_FIXTURE_ENABLED = process.env.E2E_STRIPE_FIXTURE === "1"
const CONTROL =
  process.env.E2E_STRIPE_FIXTURE_CONTROL_URL ?? "http://127.0.0.1:12112"

/** The hosted page URL the fixture hands out: the storefront accepts only this host, and the route below answers it locally. */
export const FIXTURE_CHECKOUT_URL = /^https:\/\/checkout\.stripe\.com\//

export type FixtureSessionInfo = {
  id: string
  status: "open" | "complete" | "expired"
  payment_status: string
  amount_total: number
  success_url: string
  cancel_url: string
  url: string
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const res = await fetch(`${CONTROL}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = (await res.json()) as T & { error?: string }
  if (!res.ok)
    throw new Error(`stripe fixture ${path}: ${json.error ?? res.status}`)
  return json
}

/** Answers the fixture's hosted URL with a stub page, so the browser needs no network. */
export async function stubFixtureCheckoutPage(page: Page) {
  await page.route(FIXTURE_CHECKOUT_URL, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>Stripe fixture</title><p>Fixture checkout page</p>",
    })
  )
}

export const fixtureSessions = () =>
  call<FixtureSessionInfo[]>("GET", "/sessions")
export const resetFixture = () => call("POST", "/reset", {})
export const failNextCreate = (n = 1) =>
  call("POST", "/fail-next-create", { n })
/** The customer pays the newest open session; the signed webhook is delivered. */
export const payOnFixture = () =>
  call<{ session_id: string; webhook_status: number }>("POST", "/pay", {})
export const expireOnFixture = () =>
  call<{ session_id: string; webhook_status: number }>("POST", "/expire", {})

export async function newestSession() {
  const all = await fixtureSessions()
  const s = all[all.length - 1]
  if (!s) throw new Error("fixture has no session")
  return s
}
