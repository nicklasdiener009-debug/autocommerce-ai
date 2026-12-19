import {
  ContainerRegistrationKeys,
  Modules,
  PaymentWebhookEvents,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ORDER_ACCESS_MODULE } from "../modules/order-access"
import type OrderAccessModuleService from "../modules/order-access/service"
import { evaluateCapture } from "../api/guards/stripe-webhook"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "./checkout/constants"
import {
  planReplay,
  REPLAY_CLAIM_STALE_MS,
  signReplayBody,
  type ReplayPlan,
} from "../modules/stripe-checkout/dead-letter"
import {
  isDisputeEventType,
  isRefundEventType,
  mapDisputeEvent,
  mapRefundEvent,
  mapStripeEvent,
} from "../modules/stripe-checkout/webhook"
import { handleProviderRefundFailed } from "../workflows/post-purchase/flows"
import { recordStripeDispute } from "../workflows/finance/disputes"
import { formatLog } from "./log"

export type ReplayResult =
  | { result: "replayed" }
  | { result: "noop"; code: "already_replayed" | "already_processed" }
  | { result: "refused"; code: string }
  | { result: "still_failing"; code: string }

/**
 * Replays one dead-lettered Stripe event (B167-03), admin only (the route
 * checks). It runs the same checks as the webhook (evaluateCapture) and then
 * hands the event to Medusa's payment worker exactly like a delivery, with the
 * stored body re-signed with a fresh timestamp so the worker's unchanged
 * signature check applies. Never logs the payload.
 *
 * Exactly once (B170-01, IR-200 M1): the letter is taken with an atomic
 * pending -> replaying update, so two clicks emit once. A `processing_failed`
 * letter's event was answered 500, so Stripe keeps redelivering it: the replay
 * claims the Stripe event id like a delivery before it acts, and when a
 * delivery already holds that claim the event was processed (or is being
 * processed) by Stripe's retry: the letter becomes `superseded` and nothing
 * is emitted. On failure the claim is released and the letter is pending
 * again. Every write carries the letter claim's token (IR-206 M1), and the
 * letter records that its replay holds the event claim: a replay retaken
 * after a crash treats that claim as its own and processes the event, and the
 * crashed replay, should it wake up, can no longer release or finish.
 */
export async function replayDeadLetter(
  scope: MedusaContainer,
  id: string,
  webhookSecret: string | undefined,
  now: Date = new Date()
): Promise<ReplayResult> {
  const orderAccess =
    scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const logger = scope.resolve(ContainerRegistrationKeys.LOGGER) as {
    info(m: string): void
  }
  const rec = await orderAccess.retrieveStripeDeadLetter(id)
  const staleClaim =
    rec.status === "replaying" &&
    now.getTime() - new Date(rec.updated_at as any).getTime() >
      REPLAY_CLAIM_STALE_MS
  const plan: ReplayPlan = planReplay(
    { ...rec, status: staleClaim ? "pending" : rec.status },
    await orderAccess.hasPendingCapture(rec.related_ref)
  )
  if (plan.action === "noop") return { result: "noop", code: plan.code }
  if (plan.action === "refuse") return { result: "refused", code: plan.code }

  const token = await orderAccess.claimDeadLetterForReplay(id, now)
  if (!token) {
    // Another click or a Stripe delivery got there first.
    const cur = await orderAccess.retrieveStripeDeadLetter(id)
    if (cur.status === "replayed")
      return { result: "noop", code: "already_replayed" }
    if (cur.status === "superseded")
      return { result: "noop", code: "already_processed" }
    return { result: "refused", code: "in_progress" }
  }
  const attempts = rec.attempts + 1
  const finish = (
    status: "pending" | "replayed" | "superseded",
    last_error: string | null
  ) =>
    orderAccess.finishDeadLetterReplay(id, token, {
      status,
      attempts,
      last_error,
    })

  // Only a processing_failed letter had its event claim released (500); the
  // other reasons were answered 200 and their claim is still held.
  let ownsEventClaim = false
  if (rec.reason === "processing_failed") {
    let claim: "claimed" | "owned" | "taken" | "lost"
    try {
      claim = await orderAccess.claimStripeEventForReplay(
        id,
        rec.event_type,
        token
      )
    } catch {
      await finish("pending", "dedupe_unavailable")
      return { result: "still_failing", code: "dedupe_unavailable" }
    }
    // retaken by a newer replay while this one waited (it was stale)
    if (claim === "lost") return { result: "refused", code: "in_progress" }
    // "owned": the letter's own earlier replay claimed the event and died
    // before finishing, so nothing was processed: go on (IR-206 M1). Only a
    // claim held by a Stripe delivery closes the letter.
    if (claim === "taken") {
      await finish("superseded", null)
      logger.info(
        formatLog("stripe-webhook", "dead_letter.superseded", {
          event_id: id,
          event_type: rec.event_type,
        })
      )
      return { result: "noop", code: "already_processed" }
    }
    ownsEventClaim = true
  }

  const fail = async (code: string): Promise<ReplayResult> => {
    if (ownsEventClaim)
      await orderAccess
        .releaseStripeEventForReplay(id, token)
        .catch(() => undefined)
    await finish("pending", code)
    return { result: "still_failing", code }
  }
  const done = async (): Promise<ReplayResult> => {
    await finish("replayed", null)
    // a late redelivery of the same event is then a duplicate
    if (!ownsEventClaim)
      await orderAccess.claimStripeEvent(id, rec.event_type).catch(() => false)
    logger.info(
      formatLog("stripe-webhook", "dead_letter.replayed", {
        event_id: id,
        event_type: rec.event_type,
      })
    )
    return { result: "replayed" }
  }

  let event: any
  try {
    event = JSON.parse(rec.raw_body)
  } catch {
    return fail("unparseable")
  }

  if (isDisputeEventType(rec.event_type)) {
    const dispute = mapDisputeEvent(event)
    if (dispute.action !== "dispute") return fail(dispute.reason)
    try {
      await recordStripeDispute(scope as any, dispute)
    } catch {
      return fail("processing_failed")
    }
    return done()
  }

  if (isRefundEventType(rec.event_type)) {
    const refund = mapRefundEvent(event)
    if (refund.action !== "refund_failed") return fail(refund.reason)
    try {
      await handleProviderRefundFailed(scope as any, refund)
    } catch {
      return fail("processing_failed")
    }
    return done()
  }

  const mapped = mapStripeEvent(event)
  if (mapped.action === "not_supported")
    return fail(mapped.reason ?? "not_supported")
  if (mapped.action === "captured") {
    let verdict
    try {
      verdict = await evaluateCapture(scope as any, orderAccess, mapped, {
        event_id: id,
        event_type: rec.event_type,
        payment_session_id: mapped.session_id,
        order_ref: mapped.order_ref,
      })
    } catch {
      return fail("processing_failed")
    }
    if (verdict !== "ok") return fail(verdict)
  }

  try {
    const paymentService = scope.resolve(Modules.PAYMENT) as any
    const providers = await paymentService.listPaymentProviders({
      id: `pp_${STRIPE_CHECKOUT_PROVIDER_ID.replace(/^pp_/, "")}`,
      is_enabled: true,
    })
    if (!providers.length) return fail("provider_disabled")
    const eventBus = scope.resolve(Modules.EVENT_BUS) as any
    await eventBus.emit(
      {
        name: PaymentWebhookEvents.WebhookReceived,
        data: {
          provider: STRIPE_CHECKOUT_PROVIDER_ID.replace(/^pp_/, ""),
          payload: {
            data: event,
            rawData: Buffer.from(rec.raw_body, "utf8"),
            headers: {
              "stripe-signature": signReplayBody(rec.raw_body, webhookSecret),
            },
          },
        },
      },
      { delay: 0, attempts: 3 }
    )
  } catch {
    return fail("emit_failed")
  }
  return done()
}
