import Stripe from "stripe"
import { randomBytes } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { asValue } from "@medusajs/framework/awilix"
import type { FixtureSession } from "./fixtures/stripe-fixture-server"
import {
  COST_COMPONENT_KEYS,
  type CostModel,
} from "../src/lib/pricing/cost-model"
import {
  COST_SOURCE_KEY,
  type CostSource,
} from "../src/workflows/pricing/cost-source"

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
  // Suites create many carts from one local IP; public-abuse.spec sets
  // its own low limits per test (AG-015-38).
  STORE_CART_CREATE_RATE_LIMIT: "100000",
  STORE_CART_WRITE_RATE_LIMIT: "100000",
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

/**
 * Margin floor fixture (B130-06). Checkout start refuses a store cart whose
 * cost data is missing or below the 20 % floor. Suites that test other paths
 * bind this cost source (FIXTURE: supplier cost 0, every cost-v1 component
 * known, fee 0) so their store carts keep the floor; the floor itself is
 * tested in store-price-floor.spec.ts and the unit specs.
 */
export function bindMarginFloorFixture(container: MedusaContainer) {
  const source: CostSource = {
    async derive(store, variant_id) {
      return {
        cost_observed_at: new Date(),
        inputs: {
          cost_model: {
            version: "cost-v1",
            variant_id,
            store_id: store.id,
            market: store.market,
            currency: store.currency as "eur",
            components: Object.fromEntries(
              COST_COMPONENT_KEYS.map((k) => [
                k,
                {
                  amount_minor: 0,
                  currency: store.currency as "eur",
                  class: "known" as const,
                  source_ref: `fixture:${k}`,
                },
              ])
            ) as CostModel["components"],
          },
          rule_set: {
            version: "fixture-margin-floor",
            min_contribution_margin_bp: 2000,
            max_change_bp: 10000,
            min_hours_between_changes: 0,
            rounding: "none",
          },
          evidence: {
            vat_bp: store.market === "de" ? 1900 : 2100,
            vat_basis: "test_configuration",
            fee_schedule: { fee_bp: 0, fee_fixed_minor: 0, class: "known" },
            competitor: { status: "unavailable" },
            demand: { status: "unavailable" },
          },
          exchange_rate: null,
          exchange_rate_max_age_s: 86400,
        },
      }
    },
  }
  container.register(COST_SOURCE_KEY, asValue(source))
  return source
}
