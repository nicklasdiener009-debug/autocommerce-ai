import { MedusaError } from "@medusajs/framework/utils"
import Stripe from "stripe"
import { assertStripeTestKey } from "./guard"

export type StripeEndpoint = {
  host: string
  port: number
  protocol: "http" | "https"
}

export type StripeCheckoutOptions = {
  /** Stripe TEST secret key (sk_test_...). Live keys are refused. */
  apiKey?: string
  /** Webhook signing secret (whsec_...). */
  webhookSecret?: string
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
  const apiKey = env.STRIPE_TEST_SECRET_KEY || undefined
  assertStripeTestKey(apiKey)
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
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || undefined,
    storefrontUrl: env.STOREFRONT_URL || undefined,
    apiEndpoint,
  }
}

const clients = new Map<string, Stripe>()

export function createStripeClient(
  options: StripeCheckoutOptions
): Stripe | null {
  if (!options.apiKey) {
    return null
  }
  assertStripeTestKey(options.apiKey)
  const cacheKey = `${options.apiKey}|${JSON.stringify(options.apiEndpoint ?? {})}`
  let client = clients.get(cacheKey)
  if (!client) {
    client = new Stripe(options.apiKey, {
      maxNetworkRetries: 2,
      telemetry: false,
      appInfo: { name: "autocommerce-stripe-checkout" },
      ...(options.apiEndpoint ?? {}),
    })
    clients.set(cacheKey, client)
  }
  return client
}
