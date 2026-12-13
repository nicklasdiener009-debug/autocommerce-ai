import { STRIPE_CALL_BUDGET_MS } from "../../modules/stripe-checkout/timeouts"

/** Payment provider id (first-shopping-journey.md section 6). */
export const STRIPE_CHECKOUT_PROVIDER_ID = "pp_stripe-checkout_stripe-checkout"

/** Supported markets: region country -> Stripe/storefront locale (section 2). */
export const MARKET_LOCALE: Record<string, "nl" | "de"> = { nl: "nl", de: "de" }

export const CART_ID_PATTERN = /^cart_[0-9A-Z]{26}$/

/**
 * Lock key the start route holds while it validates the cart and creates or
 * reuses the payment session (concurrent start calls for one cart). The
 * webhook path does not take it: duplicate deliveries are stopped by the
 * processed_stripe_event claim, and cart changes after a paid session are
 * refused by the provider's deletePayment.
 */
export function cartLockKey(cartId: string) {
  return `ac-checkout:${cartId}`
}

/**
 * Lease of the cart lock in seconds (B137-07). Medusa's Redis provider renews
 * the lease every third of it while the start job runs; the lease only decides
 * how long renewals may fail (Redis blip) before another start can enter. It
 * must outlast one whole Stripe call (all tries and backoff) plus a margin, so
 * a renewal gap during a hung Stripe call cannot hand the cart to a second
 * start. A lost lease aborts the job's signal and makes execute throw.
 */
export const CART_LOCK_MARGIN_MS = 30_000
export const CART_LOCK_EXPIRE_SECONDS = Math.ceil(
  (STRIPE_CALL_BUDGET_MS + CART_LOCK_MARGIN_MS) / 1000
)
/** Seconds a start call waits to acquire the cart lock. */
export const CART_LOCK_WAIT_SECONDS = 15
