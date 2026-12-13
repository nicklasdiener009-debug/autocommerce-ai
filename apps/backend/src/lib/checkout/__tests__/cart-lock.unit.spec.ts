import { CART_LOCK_EXPIRE_SECONDS, CART_LOCK_MARGIN_MS } from "../constants"
import {
  STRIPE_CALL_BUDGET_MS,
  STRIPE_MAX_NETWORK_RETRIES,
  STRIPE_MAX_RETRY_DELAY_MS,
  STRIPE_TIMEOUT_MS,
} from "../../../modules/stripe-checkout/timeouts"
import { createStripeClient } from "../../../modules/stripe-checkout/client"

// B137-07: the cart lock lease outlives one whole Stripe call plus a margin.
describe("cart lock lease vs Stripe call budget", () => {
  const key = "sk_" + "test_" + "y".repeat(24)
  const client = createStripeClient({ apiKey: key } as any) as any

  it("the budget matches the real client's timeout, retries and stripe-node's backoff cap", () => {
    expect(client.getApiField("timeout")).toBe(STRIPE_TIMEOUT_MS)
    expect(client.getMaxNetworkRetries()).toBe(STRIPE_MAX_NETWORK_RETRIES)
    expect(client.getMaxNetworkRetryDelay() * 1000).toBe(
      STRIPE_MAX_RETRY_DELAY_MS
    )
    expect(STRIPE_CALL_BUDGET_MS).toBe(
      (STRIPE_MAX_NETWORK_RETRIES + 1) * STRIPE_TIMEOUT_MS +
        STRIPE_MAX_NETWORK_RETRIES * STRIPE_MAX_RETRY_DELAY_MS
    )
  })

  it("the lease exceeds the Stripe budget plus the margin", () => {
    expect(CART_LOCK_MARGIN_MS).toBeGreaterThanOrEqual(10_000)
    expect(CART_LOCK_EXPIRE_SECONDS * 1000).toBeGreaterThanOrEqual(
      STRIPE_CALL_BUDGET_MS + CART_LOCK_MARGIN_MS
    )
    // Above locking-redis' 60 s default, which a 70 s Stripe call would outlast.
    expect(CART_LOCK_EXPIRE_SECONDS).toBeGreaterThan(60)
  })
})
