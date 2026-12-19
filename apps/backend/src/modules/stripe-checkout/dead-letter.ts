import Stripe from "stripe"
import {
  DISPUTE_EVENT_TYPES,
  HANDLED_EVENT_TYPES,
  REFUND_EVENT_TYPES,
  isDisputeEventType,
  isRefundEventType,
} from "./webhook"

/**
 * Pure rules for the webhook dead letter and replay (B167-03). No I/O.
 */

export type DeadLetterReason =
  | "orphaned"
  | "amount_mismatch"
  | "binding_mismatch"
  | "processing_failed"
  | "not_supported"

/**
 * pending: waiting for an admin replay. replaying: one replay holds it (atomic
 * pending -> replaying claim, so two clicks emit once). replayed: our replay
 * processed it. superseded: a later Stripe delivery of the same event id was
 * processed (B170-01), so a replay must not process it again. expired: the
 * retention sweep redacted the body of a letter nobody replayed.
 */
export type DeadLetterStatus =
  "pending" | "replaying" | "replayed" | "superseded" | "expired"

/** A `replaying` claim older than this is treated as a crashed replay. */
export const REPLAY_CLAIM_STALE_MS = 10 * 60 * 1000

/** Stored body after the retention window (B170-01, L6): no personal data. */
export const REDACTED_BODY = "[redacted]"

export type DeadLetterRecord = {
  id: string
  event_type: string
  related_ref: string | null
  raw_body: string
  status: string
}

const CAPTURE_TYPES: readonly string[] = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
]

/** Only events our handlers know are worth keeping; the rest is noise. */
export function isReplayableType(type: unknown): boolean {
  return (
    typeof type === "string" &&
    ((HANDLED_EVENT_TYPES as readonly string[]).includes(type) ||
      (DISPUTE_EVENT_TYPES as readonly string[]).includes(type) ||
      (REFUND_EVENT_TYPES as readonly string[]).includes(type))
  )
}

export function isCaptureType(type: string): boolean {
  return CAPTURE_TYPES.includes(type)
}

/** Events that only make sense after the payment was captured. */
export function needsCapturedPayment(type: string): boolean {
  return isDisputeEventType(type) || /^(charge\.refund|refund\.)/.test(type)
}

/**
 * The payment intent id, so a capture, its refunds and its disputes share one
 * ref and the out-of-order check can match them (B170-01). A capture without
 * a payment intent falls back to its payment session id; else null.
 */
export function relatedRef(event: Stripe.Event): string | null {
  const o = event.data?.object as any
  if (!o || typeof o !== "object") return null
  const pi =
    typeof o.payment_intent === "string"
      ? o.payment_intent
      : o.payment_intent?.id
  if (typeof pi === "string" && pi) return pi
  if (isDisputeEventType(event.type) || isRefundEventType(event.type))
    return null
  const sid = o.metadata?.session_id
  return typeof sid === "string" ? sid : null
}

export type ReplayPlan =
  | { action: "replay" }
  | { action: "noop"; code: "already_replayed" | "already_processed" }
  | {
      action: "refuse"
      code: "out_of_order" | "not_replayable" | "in_progress" | "redacted"
    }

/**
 * Decides what a replay may do. A processed record (replayed by us, or
 * superseded by a later Stripe delivery) is a no-op, so a second click or a
 * Stripe retry never double-handles. A letter another replay holds is
 * refused. A refund or dispute is refused while an earlier capture for the
 * same payment is still waiting in the dead letter (refund before capture):
 * replay the capture first.
 */
export function planReplay(
  rec: Pick<DeadLetterRecord, "event_type" | "status"> & {
    raw_body?: string
  },
  earlierCapturePending: boolean
): ReplayPlan {
  if (rec.status === "replayed")
    return { action: "noop", code: "already_replayed" }
  if (rec.status === "superseded")
    return { action: "noop", code: "already_processed" }
  if (rec.status === "replaying")
    return { action: "refuse", code: "in_progress" }
  if (rec.status === "expired" || rec.raw_body === REDACTED_BODY)
    return { action: "refuse", code: "redacted" }
  if (needsCapturedPayment(rec.event_type) && earlierCapturePending) {
    return { action: "refuse", code: "out_of_order" }
  }
  if (!isReplayableType(rec.event_type)) {
    return { action: "refuse", code: "not_replayable" }
  }
  return { action: "replay" }
}

/**
 * Signs a stored raw body with a fresh timestamp so the worker's own
 * verification (verifyStripeEvent, unchanged) accepts it. Needs the webhook
 * secret, so it only works where the secret is configured. The body must have
 * been verified before it was stored.
 */
export function signReplayBody(
  rawBody: string,
  secret: string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): string {
  if (!secret) throw new Error("webhook secret not configured")
  return Stripe.webhooks.generateTestHeaderString({
    payload: rawBody,
    secret,
    timestamp: nowSeconds,
  })
}
