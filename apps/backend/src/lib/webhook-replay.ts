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
  signReplayBody,
  type ReplayPlan,
} from "../modules/stripe-checkout/dead-letter"
import {
  isDisputeEventType,
  mapDisputeEvent,
  mapStripeEvent,
} from "../modules/stripe-checkout/webhook"
import { recordStripeDispute } from "../workflows/finance/disputes"
import { formatLog } from "./log"

export type ReplayResult =
  | { result: "replayed" }
  | { result: "noop"; code: "already_replayed" }
  | { result: "refused"; code: string }
  | { result: "still_failing"; code: string }

/**
 * Replays one dead-lettered Stripe event (B167-03), admin only (the route
 * checks). It runs the same checks as the webhook (evaluateCapture) and then
 * hands the event to Medusa's payment worker exactly like a delivery, with the
 * stored body re-signed with a fresh timestamp so the worker's unchanged
 * signature check applies. Never logs the payload.
 */
export async function replayDeadLetter(
  scope: MedusaContainer,
  id: string,
  webhookSecret: string | undefined
): Promise<ReplayResult> {
  const orderAccess =
    scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const logger = scope.resolve(ContainerRegistrationKeys.LOGGER) as {
    info(m: string): void
  }
  const rec = await orderAccess.retrieveStripeDeadLetter(id)
  const plan: ReplayPlan = planReplay(
    rec,
    await orderAccess.hasPendingCapture(rec.related_ref)
  )
  if (plan.action === "noop") return { result: "noop", code: plan.code }
  if (plan.action === "refuse") return { result: "refused", code: plan.code }

  const fail = async (code: string): Promise<ReplayResult> => {
    await orderAccess.updateStripeDeadLetters({
      id,
      attempts: rec.attempts + 1,
      last_error: code,
    })
    return { result: "still_failing", code }
  }
  const done = async (): Promise<ReplayResult> => {
    await orderAccess.updateStripeDeadLetters({
      id,
      status: "replayed",
      attempts: rec.attempts + 1,
      last_error: null,
    })
    // a late redelivery of the same event is then a duplicate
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
