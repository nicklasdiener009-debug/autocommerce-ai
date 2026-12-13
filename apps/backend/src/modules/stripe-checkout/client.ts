import { MedusaError } from "@medusajs/framework/utils"
import Stripe from "stripe"
import {
  activeStripeKey,
  assertStripeKeyAllowed,
  stripeWebhookSecret,
  stripeWebhookSecretPrevious,
} from "./guard"
import { assertReturnSecret } from "./return-url"
import { STRIPE_MAX_NETWORK_RETRIES, STRIPE_TIMEOUT_MS } from "./timeouts"

export type StripeEndpoint = {
  host: string
  port: number
  protocol: "http" | "https"
}

export type StripeCheckoutOptions = {
  /**
   * Stripe secret key: STRIPE_TEST_SECRET_KEY (sk_test_ only) or, under the
   * live-payments policy in guard.ts, STRIPE_LIVE_SECRET_KEY (B132-08).
   */
  apiKey?: string
  /** Webhook signing secret (whsec_...). */
  webhookSecret?: string
  /** Previous webhook secret, accepted only for verification (rotation). */
  webhookSecretPrevious?: string
  /**
   * Dedicated HMAC secret for store return URLs (AG-007-17). Falls back to
   * apiKey when unset.
   */
  returnSecret?: string
  /** Previous return URL secret, accepted only for verification (rotation). */
  returnSecretPrevious?: string
  /** Storefront origin used for success and cancel URLs. */
  storefrontUrl?: string
  /**
   * Test-only API endpoint for the integration tests' local Stripe fixture
   * server. Only honoured when NODE_ENV=test (see stripeOptionsFromEnv).
   */
  apiEndpoint?: StripeEndpoint
}

/**
 * Single source for the provider options (medusa-config.ts) and for the order
 * status route, which also reads Checkout Sessions.
 */
export function stripeOptionsFromEnv(
  env: Record<string, string | undefined> = process.env
): StripeCheckoutOptions {
  // B132-08 (IR-W2-101 L8): STRIPE_TEST_SECRET_KEY is strictly test; a live
  // key is read only from STRIPE_LIVE_SECRET_KEY and only under the policy.
  const apiKey = activeStripeKey(env).key
  const returnSecret = env.CHECKOUT_RETURN_SECRET || undefined
  const returnSecretPrevious = env.CHECKOUT_RETURN_SECRET_PREVIOUS || undefined
  assertReturnSecret(returnSecret, "CHECKOUT_RETURN_SECRET")
  assertReturnSecret(returnSecretPrevious, "CHECKOUT_RETURN_SECRET_PREVIOUS")
  if (env.NODE_ENV === "production" && apiKey && !returnSecret) {
    // Without a dedicated secret the return links would be signed with the
    // Stripe key itself; production must not start that way.
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "CHECKOUT_RETURN_SECRET is required in production when Stripe is configured"
    )
  }
  let apiEndpoint: StripeEndpoint | undefined
  if (env.NODE_ENV === "test" && env.STRIPE_FIXTURE_API_URL) {
    const url = new URL(env.STRIPE_FIXTURE_API_URL)
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "STRIPE_FIXTURE_API_URL must point at localhost"
      )
    }
    apiEndpoint = {
      host: url.hostname,
      port: Number(url.port),
      protocol: url.protocol === "https:" ? "https" : "http",
    }
  }
  return {
    apiKey,
    // L7: live mode verifies with its own secret, never the test one.
    webhookSecret: stripeWebhookSecret(env),
    webhookSecretPrevious: stripeWebhookSecretPrevious(env),
    returnSecret,
    returnSecretPrevious,
    storefrontUrl: env.STOREFRONT_URL || undefined,
    apiEndpoint,
  }
}

const clients = new Map<string, Stripe>()

export {
  STRIPE_CALL_BUDGET_MS,
  STRIPE_MAX_NETWORK_RETRIES,
  STRIPE_TIMEOUT_MS,
} from "./timeouts"

export function createStripeClient(
  options: StripeCheckoutOptions
): Stripe | null {
  if (!options.apiKey) {
    return null
  }
  assertStripeKeyAllowed(options.apiKey)
  const cacheKey = `${options.apiKey}|${JSON.stringify(options.apiEndpoint ?? {})}`
  let client = clients.get(cacheKey)
  if (!client) {
    client = new Stripe(options.apiKey, {
      maxNetworkRetries: STRIPE_MAX_NETWORK_RETRIES,
      // Default is 80 s per try: a hung Stripe call would hold a checkout request for minutes.
      timeout: STRIPE_TIMEOUT_MS,
      telemetry: false,
      appInfo: { name: "autocommerce-stripe-checkout" },
      ...(options.apiEndpoint ?? {}),
    })
    clients.set(cacheKey, client)
  }
  return client
}
