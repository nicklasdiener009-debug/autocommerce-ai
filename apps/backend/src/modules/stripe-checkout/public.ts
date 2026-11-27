import { createStripeClient, stripeOptionsFromEnv } from "./client"
import { checkoutOutcome, type CheckoutOutcome } from "./webhook"

/**
 * The read-only surface other modules use (code review AG7-14, ADR-0002:
 * modules talk through interfaces, not internals). Nothing here creates,
 * changes or expires a Stripe object.
 */

export { checkoutOutcome }
export type { CheckoutOutcome }

/** Retrieves a Checkout Session with its PaymentIntent expanded. */
export type CheckoutSessionLookup = (checkoutSessionId: string) => Promise<any>

/** A lookup bound to the configured TEST account, or null when Stripe is not configured. */
export function createCheckoutSessionLookup(
  env: NodeJS.ProcessEnv = process.env
): CheckoutSessionLookup | null {
  const stripe = createStripeClient(stripeOptionsFromEnv(env))
  return stripe
    ? (id) =>
        stripe.checkout.sessions.retrieve(id, { expand: ["payment_intent"] })
    : null
}

/** When the customer paid: the PaymentIntent's creation, else the session's (ms). */
export function checkoutPaidAtMs(cs: any): number | null {
  const pi = cs?.payment_intent
  const created =
    pi && typeof pi === "object" && typeof pi.created === "number"
      ? pi.created
      : cs?.created
  return typeof created === "number" ? created * 1000 : null
}
