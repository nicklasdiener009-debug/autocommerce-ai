import type Stripe from "stripe"
import { fromCents } from "./money"

/**
 * Pure mapping of verified Stripe events and retrieved Checkout Sessions
 * (first-shopping-journey.md section 6). No I/O, so every branch is unit-tested.
 */

export type MappedAction = "captured" | "failed" | "canceled" | "not_supported"

export type MappedEvent = {
  action: MappedAction
  /** Medusa payment session ID from the Checkout Session metadata. */
  session_id?: string
  order_ref?: string
  checkout_session_id?: string
  /** Stripe amount_total converted back to a Medusa decimal string ("12.34"). */
  amount?: string
  amount_cents?: number
  /** Why the event maps to not_supported (for logs; no personal data). */
  reason?: string
}

export const HANDLED_EVENT_TYPES = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
] as const

function refs(session: Stripe.Checkout.Session) {
  const metadata = session.metadata ?? {}
  return {
    session_id:
      typeof metadata.session_id === "string" ? metadata.session_id : undefined,
    order_ref:
      typeof metadata.order_ref === "string"
        ? metadata.order_ref
        : (session.client_reference_id ?? undefined),
    checkout_session_id: session.id,
  }
}

/**
 * True when Stripe collected exactly what we asked for: `amount_total` equals
 * `metadata.amount_cents` (written from the Medusa amount at creation),
 * currency EUR, TEST mode.
 */
export function amountMatches(session: Stripe.Checkout.Session): boolean {
  const expected = session.metadata?.amount_cents
  if (typeof expected !== "string" || !/^[1-9]\d*$/.test(expected)) {
    return false
  }
  return (
    session.livemode === false &&
    session.currency === "eur" &&
    typeof session.amount_total === "number" &&
    Number.isInteger(session.amount_total) &&
    String(session.amount_total) === expected
  )
}

export function mapStripeEvent(event: Stripe.Event): MappedEvent {
  if (!(HANDLED_EVENT_TYPES as readonly string[]).includes(event.type)) {
    return { action: "not_supported", reason: "unhandled_event_type" }
  }
  const session = event.data?.object as Stripe.Checkout.Session | undefined
  if (!session || session.object !== "checkout.session") {
    return { action: "not_supported", reason: "not_a_checkout_session" }
  }
  const r = refs(session)
  if (event.livemode !== false || session.livemode !== false) {
    return { action: "not_supported", reason: "livemode", ...r }
  }
  if (!r.session_id) {
    return { action: "not_supported", reason: "missing_session_id", ...r }
  }
  if (session.mode !== "payment") {
    return { action: "not_supported", reason: "unexpected_mode", ...r }
  }

  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      if (session.payment_status !== "paid") {
        // completed with an async method that has not settled, or
        // no_payment_required: never a capture
        return {
          action: "not_supported",
          reason: `payment_status_${session.payment_status}`,
          ...r,
        }
      }
      if (!amountMatches(session)) {
        return { action: "not_supported", reason: "amount_mismatch", ...r }
      }
      return {
        action: "captured",
        ...r,
        amount_cents: session.amount_total as number,
        amount: fromCents(session.amount_total as number),
      }
    }
    case "checkout.session.async_payment_failed":
      return { action: "failed", ...r }
    case "checkout.session.expired":
      return { action: "canceled", ...r }
  }
  return { action: "not_supported", reason: "unhandled_event_type" }
}

export type SessionBinding = {
  session_id: unknown
  amount_cents: unknown
}

export type CheckoutOutcome =
  | "captured"
  | "pending_authorization"
  | "pending"
  | "canceled"
  | "failed"
  | "error"

/**
 * Maps a retrieved Checkout Session for authorizePayment / getPaymentStatus /
 * the order status route. The session must be bound to this Medusa payment
 * session and amount; any mismatch is "error", never a capture.
 */
export function checkoutOutcome(
  session: Stripe.Checkout.Session,
  binding: SessionBinding
): CheckoutOutcome {
  const bound =
    session.metadata?.session_id === binding.session_id &&
    String(session.metadata?.amount_cents) === String(binding.amount_cents) &&
    session.livemode === false &&
    session.currency === "eur" &&
    session.mode === "payment"
  if (!bound) {
    return "error"
  }
  switch (session.status) {
    case "expired":
      return "canceled"
    case "open":
      return "pending"
    case "complete":
      if (session.payment_status === "paid") {
        return amountMatches(session) ? "captured" : "error"
      }
      if (session.payment_status === "unpaid") {
        const pi = session.payment_intent
        if (pi && typeof pi === "object") {
          if (
            pi.status === "requires_payment_method" ||
            pi.status === "canceled"
          ) {
            return "failed"
          }
        }
        return "pending_authorization"
      }
      // no_payment_required is never captured
      return "error"
    default:
      return "error"
  }
}
