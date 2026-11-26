/** Payment provider id (first-shopping-journey.md section 6). */
export const STRIPE_CHECKOUT_PROVIDER_ID = "pp_stripe-checkout_stripe-checkout"

/** Supported markets: region country -> Stripe/storefront locale (section 2). */
export const MARKET_LOCALE: Record<string, "nl" | "de"> = { nl: "nl", de: "de" }

export const CART_ID_PATTERN = /^cart_[0-9A-Z]{26}$/

/** Lock key shared by the start route and the webhook middleware. */
export function cartLockKey(cartId: string) {
  return `ac-checkout:${cartId}`
}
