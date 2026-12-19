import type Stripe from "stripe"
import { fromCents } from "./money"
import type { ProviderRefundStatus } from "../../lib/post-purchase/refunds"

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

/**
 * Stripe disputes (chargebacks), B157-02. They are not payment-session
 * events: the guard books them in the finance ledger and never passes them
 * to Medusa's payment workflow (which would answer not_supported anyway).
 */
export const DISPUTE_EVENT_TYPES = [
  "charge.dispute.created",
  "charge.dispute.closed",
  // Stripe's money events (IR-W2-173 M1): an inquiry that becomes a
  // chargeback sends funds_withdrawn, never a second created.
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
] as const

export type DisputeEventType = (typeof DISPUTE_EVENT_TYPES)[number]

/**
 * Dispute statuses where Stripe has withdrawn the disputed amount from the
 * balance. Inquiries (`warning_*`) and `prevented` move no money (an appeal follows
 * a lost dispute, so the money is already out); any status
 * Stripe adds later is treated as "no money moved" until mapped here.
 */
export const FUNDS_WITHDRAWN_STATUSES = [
  "needs_response",
  "under_review",
  "appeal_needs_response",
  "appeal_under_review",
  "won",
  "lost",
] as const

export type MappedDispute =
  | {
      action: "dispute"
      event_type: DisputeEventType
      dispute_id: string
      payment_intent_id: string
      charge_id: string | null
      amount_minor: number
      currency: string
      status: string
      /** Stripe's reason code (for example `fraudulent`), no personal data. */
      reason: string | null
      /** True when Stripe has taken the amount out of the balance. */
      funds_withdrawn: boolean
      /**
       * True when Stripe has given the amount back: closed as won, or a
       * funds_reinstated event.
       */
      funds_reinstated: boolean
      dispute_created_at: Date
      event_created_at: Date
    }
  | { action: "not_supported"; reason: string; dispute_id?: string }

/** Statuses a closed dispute can carry. */
const FINAL_STATUSES: readonly string[] = [
  "won",
  "lost",
  "warning_closed",
  "prevented",
]

const DISPUTE_ID = /^dp_[A-Za-z0-9_]{1,250}$/
const PI_ID = /^pi_[A-Za-z0-9_]{1,250}$/
const CH_ID = /^(ch|py)_[A-Za-z0-9_]{1,250}$/
const CODE = /^[a-z][a-z0-9_]{0,63}$/

const idOf = (v: unknown): string | null =>
  typeof v === "string"
    ? v
    : v && typeof v === "object" && typeof (v as any).id === "string"
      ? (v as any).id
      : null

const unixDate = (v: unknown, fallback: Date): Date =>
  typeof v === "number" && Number.isInteger(v) && v > 0
    ? new Date(v * 1000)
    : fallback

export const isDisputeEventType = (t: unknown): t is DisputeEventType =>
  (DISPUTE_EVENT_TYPES as readonly unknown[]).includes(t)

/** Pure mapping of a verified `charge.dispute.*` event; fails closed. */
export function mapDisputeEvent(
  event: Stripe.Event,
  now: Date = new Date()
): MappedDispute {
  if (!isDisputeEventType(event.type)) {
    return { action: "not_supported", reason: "unhandled_event_type" }
  }
  const d = event.data?.object as Partial<Stripe.Dispute> | undefined
  if (!d || d.object !== "dispute") {
    return { action: "not_supported", reason: "not_a_dispute" }
  }
  const dispute_id = typeof d.id === "string" ? d.id : ""
  if (!DISPUTE_ID.test(dispute_id)) {
    return { action: "not_supported", reason: "invalid_dispute_id" }
  }
  if (event.livemode !== false || d.livemode !== false) {
    return { action: "not_supported", reason: "livemode", dispute_id }
  }
  const pi = idOf(d.payment_intent)
  if (!pi || !PI_ID.test(pi)) {
    return {
      action: "not_supported",
      reason: "missing_payment_intent",
      dispute_id,
    }
  }
  const amount = d.amount
  if (
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  ) {
    return { action: "not_supported", reason: "invalid_amount", dispute_id }
  }
  const currency = String(d.currency ?? "").toLowerCase()
  if (!/^[a-z]{3}$/.test(currency)) {
    return { action: "not_supported", reason: "invalid_currency", dispute_id }
  }
  const status = String(d.status ?? "")
  if (!CODE.test(status)) {
    return { action: "not_supported", reason: "invalid_status", dispute_id }
  }
  if (
    event.type === "charge.dispute.closed" &&
    !FINAL_STATUSES.includes(status)
  ) {
    // A closed event always carries a final status; anything else is refused
    // rather than guessed.
    return { action: "not_supported", reason: "status_not_final", dispute_id }
  }
  const charge = idOf(d.charge)
  const reason =
    typeof d.reason === "string" && CODE.test(d.reason) ? d.reason : null
  return {
    action: "dispute",
    event_type: event.type,
    dispute_id,
    payment_intent_id: pi,
    charge_id: charge && CH_ID.test(charge) ? charge : null,
    amount_minor: amount,
    currency,
    status,
    reason,
    // a money event says by itself that the funds moved, whatever the status
    funds_withdrawn:
      event.type === "charge.dispute.funds_withdrawn" ||
      event.type === "charge.dispute.funds_reinstated" ||
      (FUNDS_WITHDRAWN_STATUSES as readonly string[]).includes(status),
    funds_reinstated:
      event.type === "charge.dispute.funds_reinstated" ||
      (event.type === "charge.dispute.closed" && status === "won"),
    dispute_created_at: unixDate(d.created, now),
    event_created_at: unixDate(event.created, now),
  }
}

// ----- refund events (B183-09) ----------------------------------------------------

/**
 * Refund events handled by the webhook guard instead of waiting for the
 * reconcile sweep. Both carry a Stripe Refund object. `refund.updated` and
 * other refund events still pass through (the sweep covers them).
 */
export const REFUND_EVENT_TYPES = [
  "refund.failed",
  "charge.refund.updated",
] as const

export type RefundEventType = (typeof REFUND_EVENT_TYPES)[number]

export const isRefundEventType = (t: unknown): t is RefundEventType =>
  (REFUND_EVENT_TYPES as readonly unknown[]).includes(t)

export type MappedRefundEvent =
  | {
      action: "refund"
      event_type: RefundEventType
      /** Stripe refund id (re_...). */
      refund_id: string
      /** Our refund request id and attempt from the refund metadata (set on create), when present. */
      refund_request_id: string | null
      attempt: number | null
      payment_intent_id: string | null
      status: ProviderRefundStatus
      amount_minor: number
      currency: string
    }
  | { action: "not_supported"; reason: string; refund_id?: string }

const REFUND_ID = /^re_[A-Za-z0-9_]{1,250}$/
const REFUND_REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/
const ATTEMPT = /^[1-9][0-9]{0,3}$/
const CURRENCY = /^[a-z]{3}$/
const REFUND_STATUSES: readonly string[] = [
  "pending",
  "requires_action",
  "succeeded",
  "failed",
  "canceled",
]

/**
 * Pure mapping of a verified refund event; fails closed: anything that is
 * not a well-formed TEST refund maps to not_supported. A refund.failed event
 * whose object does not say `failed` or `canceled` is not trusted either.
 */
export function mapRefundEvent(event: Stripe.Event): MappedRefundEvent {
  if (!isRefundEventType(event.type)) {
    return { action: "not_supported", reason: "unhandled_event_type" }
  }
  const r = event.data?.object as Partial<Stripe.Refund> | undefined
  if (!r || r.object !== "refund") {
    return { action: "not_supported", reason: "not_a_refund" }
  }
  const refund_id = typeof r.id === "string" ? r.id : ""
  if (!REFUND_ID.test(refund_id)) {
    return { action: "not_supported", reason: "invalid_refund_id" }
  }
  if (event.livemode !== false) {
    return { action: "not_supported", reason: "livemode", refund_id }
  }
  const status = String(r.status ?? "")
  if (!REFUND_STATUSES.includes(status)) {
    return { action: "not_supported", reason: "invalid_status", refund_id }
  }
  if (
    event.type === "refund.failed" &&
    status !== "failed" &&
    status !== "canceled"
  ) {
    return { action: "not_supported", reason: "status_not_failed", refund_id }
  }
  const amount = r.amount
  if (
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount < 0
  ) {
    return { action: "not_supported", reason: "invalid_amount", refund_id }
  }
  const currency = typeof r.currency === "string" ? r.currency : ""
  if (!CURRENCY.test(currency)) {
    return { action: "not_supported", reason: "invalid_currency", refund_id }
  }
  const pi = idOf(r.payment_intent)
  if (pi !== null && !PI_ID.test(pi)) {
    return {
      action: "not_supported",
      reason: "invalid_payment_intent",
      refund_id,
    }
  }
  const meta = (r.metadata ?? {}) as Record<string, unknown>
  const rawId = meta.ac_refund_request_id
  const rawAttempt = meta.ac_refund_attempt
  let refund_request_id: string | null = null
  let attempt: number | null = null
  if (rawId !== undefined || rawAttempt !== undefined) {
    // Our metadata is written together; half or malformed metadata is not ours.
    if (
      typeof rawId !== "string" ||
      !REFUND_REQUEST_ID.test(rawId) ||
      typeof rawAttempt !== "string" ||
      !ATTEMPT.test(rawAttempt)
    ) {
      return { action: "not_supported", reason: "invalid_metadata", refund_id }
    }
    refund_request_id = rawId
    attempt = Number(rawAttempt)
  }
  return {
    action: "refund",
    event_type: event.type,
    refund_id,
    refund_request_id,
    attempt,
    payment_intent_id: pi,
    status: status as ProviderRefundStatus,
    amount_minor: amount,
    currency,
  }
}
