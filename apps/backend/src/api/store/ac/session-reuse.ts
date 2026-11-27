import type Stripe from "stripe"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../lib/checkout/constants"

/**
 * Session reuse at checkout start (AG6-04, checkout-hardening.md section 2).
 * Pure functions, so every refusal reason is unit-tested.
 */

/** Reuse an open Checkout Session only if it stays open this much longer. */
export const REUSE_MARGIN_SECONDS = 5 * 60

/** The cart's stored Stripe session that start could hand out again. */
export function reuseCandidate(
  cart: any,
  totalCents: number,
  orderRef: string
) {
  const sessions: any[] = cart?.payment_collection?.payment_sessions ?? []
  return sessions.find(
    (ps) =>
      ps?.provider_id === STRIPE_CHECKOUT_PROVIDER_ID &&
      ps.status === "pending" &&
      typeof ps.data?.checkout_url === "string" &&
      typeof ps.data?.checkout_session_id === "string" &&
      ps.data?.order_ref === orderRef &&
      Number(ps.data?.amount_cents) === totalCents
  )
}

export type ReuseRefusal =
  | "not_retrieved"
  | "not_open"
  | "unexpected_session"
  | "metadata_mismatch"
  | "amount_mismatch"
  | "expires_soon"

/**
 * Why a stored session may not be reused, judged on what Stripe says now,
 * or null when it may. The cart binding is checked separately.
 */
export function reuseRefusal(
  ps: any,
  cs: Stripe.Checkout.Session | undefined,
  expected: { totalCents: number; orderRef: string; nowSeconds: number }
): ReuseRefusal | null {
  if (!cs || cs.id !== ps?.data?.checkout_session_id) {
    return "not_retrieved"
  }
  if (cs.status !== "open") {
    return "not_open"
  }
  if (cs.livemode !== false || cs.mode !== "payment" || cs.currency !== "eur") {
    return "unexpected_session"
  }
  const md = cs.metadata ?? {}
  if (
    md.session_id !== ps.id ||
    md.order_ref !== expected.orderRef ||
    cs.client_reference_id !== expected.orderRef
  ) {
    return "metadata_mismatch"
  }
  if (
    md.amount_cents !== String(expected.totalCents) ||
    cs.amount_total !== expected.totalCents
  ) {
    return "amount_mismatch"
  }
  const expiresAt = Number(cs.expires_at)
  if (!(expiresAt > expected.nowSeconds + REUSE_MARGIN_SECONDS)) {
    return "expires_soon"
  }
  return null
}
