import Stripe from "stripe"
import {
  DISPUTE_EVENT_TYPES,
  HANDLED_EVENT_TYPES,
  isDisputeEventType,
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

export type DeadLetterStatus = "pending" | "replayed"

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
      (DISPUTE_EVENT_TYPES as readonly string[]).includes(type))
  )
}

export function isCaptureType(type: string): boolean {
  return CAPTURE_TYPES.includes(type)
}

/** Events that only make sense after the payment was captured. */
export function needsCapturedPayment(type: string): boolean {
  return isDisputeEventType(type) || /^(charge\.refund|refund\.)/.test(type)
}

/** Payment session id (checkout) or payment intent id (dispute), else null. */
export function relatedRef(event: Stripe.Event): string | null {
  const o = event.data?.object as any
  if (!o || typeof o !== "object") return null
  if (isDisputeEventType(event.type)) {
    const pi =
      typeof o.payment_intent === "string"
        ? o.payment_intent
        : o.payment_intent?.id
    return typeof pi === "string" ? pi : null
  }
  const sid = o.metadata?.session_id
  return typeof sid === "string" ? sid : null
}

export type ReplayPlan =
  | { action: "replay" }
  | { action: "noop"; code: "already_replayed" }
  | { action: "refuse"; code: "out_of_order" | "not_replayable" }

/**
 * Decides what a replay may do. A processed (replayed) record is a no-op, so a
 * second click never double-handles. A refund or dispute is refused while an
 * earlier capture for the same payment is still waiting in the dead letter
 * (refund before capture): replay the capture first.
 */
export function planReplay(
  rec: Pick<DeadLetterRecord, "event_type" | "status">,
  earlierCapturePending: boolean
): ReplayPlan {
  if (rec.status === "replayed")
    return { action: "noop", code: "already_replayed" }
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
