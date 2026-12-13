import Stripe from "stripe"
import { randomBytes } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
} from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createSalesChannelsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/medusa/core-flows"
import type { FixtureSession } from "./fixtures/stripe-fixture-server"

/**
 * Test environment. Values are fixtures, not secrets: the fixture key only
 * opens the local Stripe stand-in, and the webhook secret signs local events.
 * Set before medusa-config.ts loads (top of each spec).
 */
export const FIXTURE_PORT = 12111 + Number(process.env.JEST_WORKER_ID ?? 1)
export const TEST_ENV = {
  STRIPE_TEST_SECRET_KEY: "sk_test_fixture_only_not_a_real_key",
  STRIPE_WEBHOOK_SECRET: "whsec_fixture_only_local_signing",
  STOREFRONT_URL: "http://localhost:8000",
  STRIPE_FIXTURE_API_URL: `http://127.0.0.1:${FIXTURE_PORT}`,
  PAYMENT_WEBHOOK_DELAY_MS: "50",
  STORE_CORS: "http://localhost:8000",
  ADMIN_CORS: "http://localhost:9000",
  AUTH_CORS: "http://localhost:9000",
  JWT_SECRET: "test-only-jwt",
  COOKIE_SECRET: "test-only-cookie",
  // Fresh rate limit counters per run (shared Redis, R-024).
  RATE_LIMIT_PREFIX: `ac:rl:test:${randomBytes(6).toString("hex")}`,
}

export function applyTestEnv() {
  for (const [k, v] of Object.entries(TEST_ENV)) {
    process.env[k] = v
  }
}

export const WEBHOOK_PATH = "/hooks/payment/stripe-checkout_stripe-checkout"

/** A locally signed event (FIXTURE: proves our code, not Stripe's). */
export function signedEvent(
  type: string,
  session: Partial<FixtureSession> & { id: string },
  opts: { id?: string; timestamp?: number; secret?: string } = {}
) {
  const payload = JSON.stringify({
    id: opts.id ?? `evt_test_${randomBytes(10).toString("hex")}`,
    object: "event",
    type,
    livemode: false,
    api_version: "2026-11-18.endive",
    created: Math.floor(Date.now() / 1000),
    data: { object: session },
  })
  const header = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: opts.secret ?? TEST_ENV.STRIPE_WEBHOOK_SECRET,
    timestamp: opts.timestamp,
  })
  return { payload, header }
}

export async function waitFor<T>(
  fn: () => Promise<T | undefined | null | false>,
  { timeoutMs = 20000, intervalMs = 100 } = {}
): Promise<T> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const v = await fn()
    if (v) {
      return v as T
    }
    if (Date.now() > until) {
      throw new Error("waitFor: timed out")
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
}

export async function ordersForCart(
  container: MedusaContainer,
  cartId: string
) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: cartId },
  })
  return data
}

export const NL_ADDRESS = {
  first_name: "Testa",
  last_name: "Klant",
  address_1: "Teststraat 1",
  postal_code: "1011 AB",
  city: "Amsterdam",
  country_code: "nl",
}

export const TEST_EMAIL = "guest.tester@example.com"

/** Admin bearer header for a user id (shared builder, same JWT the specs signed inline). */
export function bearerHeaders(actor_id: string, authIdentityId = "authid_test") {
  return {
    headers: {
      authorization: `Bearer ${generateJwtToken(
        {
          actor_id,
          actor_type: "user",
          auth_identity_id: authIdentityId,
          app_metadata: { user_id: actor_id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )}`,
    },
  }
}

/** Basic auth header for a secret API key token. */
export function basicAuthHeaders(token: string) {
  return {
    headers: {
      authorization: `Basic ${Buffer.from(`${token}:`).toString("base64")}`,
    },
  }
}

/** Axios options for a storefront call with one publishable key. */
export const storeRequest = (key: string) => ({
  validateStatus: () => true,
  headers: { "x-publishable-api-key": key },
})

/**
 * A sales channel on the given stock location with its own publishable key
 * (the store setup the multi-store specs repeated inline).
 */
export async function createStoreChannel(
  container: MedusaContainer,
  name: string,
  stockLocationId: string
) {
  const { result: channels } = await createSalesChannelsWorkflow(
    container
  ).run({ input: { salesChannelsData: [{ name }] } })
  const channel = channels[0].id
  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: { id: stockLocationId, add: [channel] },
  })
  const { result: keys } = await createApiKeysWorkflow(container).run({
    input: {
      api_keys: [{ title: name, type: "publishable", created_by: "" }],
    },
  })
  await linkSalesChannelsToApiKeyWorkflow(container).run({
    input: { id: keys[0].id, add: [channel] },
  })
  return { channel, key: keys[0].token, keyId: keys[0].id }
}
