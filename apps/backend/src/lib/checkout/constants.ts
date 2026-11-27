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
