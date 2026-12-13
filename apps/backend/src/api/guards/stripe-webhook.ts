import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { ORDER_ACCESS_MODULE } from "../../modules/order-access"
import type OrderAccessModuleService from "../../modules/order-access/service"
import { formatLog } from "../../lib/log"
import { toCents } from "../../modules/stripe-checkout/money"
import { verifyStripeEvent } from "../../modules/stripe-checkout/signature"
import { mapStripeEvent } from "../../modules/stripe-checkout/webhook"
import { refundFailureFromEvent } from "../../modules/stripe-checkout/refund-events"
import { handleProviderRefundFailure } from "../../workflows/post-purchase/flows"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import { flagAttention, verifyBinding } from "../../lib/checkout/cart-binding"

export const STRIPE_WEBHOOK_PATH =
  "/hooks/payment/stripe-checkout_stripe-checkout"

type Logger = {
  info(m: string): void
  warn(m: string): void
  error(m: string): void
}
type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }

const EVENT_ID = /^evt_[A-Za-z0-9_]{1,200}$/

/**
 * Synchronous pre-check on Medusa's standard webhook route
 * (first-shopping-journey.md section 6):
 * 1. bad or missing signature (300 s tolerance): 400, nothing reaches the
 *    event bus;
 * 2. Stripe event ID already claimed in the order_access module: 200, nothing
 *    else happens (duplicate or concurrent delivery);
 * 3. a paid event for a payment session Medusa no longer has: logs
 *    `payment.orphaned`, 200, nothing else happens;
 * 4. a paid event whose amount differs from the Medusa session amount: logs
 *    `payment.amount_mismatch`, 200, nothing else happens;
 * 4b. a paid event whose cart no longer matches the binding stored at
 *    checkout start (AG6-03): logs `payment.binding_mismatch`, marks the
 *    cart needs_attention, emits `ac.payment.unreconciled`, 200, no order;
 * 5. refund events (B134-09): a failed refund is recorded here
 *    (`handleProviderRefundFailure`), 200; other refund events: 200;
 * 6. otherwise Medusa's route emits the event for processPaymentWorkflow.
 * If anything downstream answers non-2xx, the claim is released so Stripe's
 * retry is processed.
 */
export async function stripeWebhookGuard(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const log = (
    level: keyof Logger,
    event: string,
    fields: Record<string, unknown> = {}
  ) => logger[level](formatLog("stripe-webhook", event, fields))

  let event
  try {
    event = verifyStripeEvent(
      (req as unknown as { rawBody?: Buffer }).rawBody,
      req.headers["stripe-signature"],
      process.env.STRIPE_WEBHOOK_SECRET
    )
  } catch {
    log("warn", "webhook.rejected", { reason: "invalid_signature" })
    res
      .status(400)
      .json({ code: "invalid_signature", message: "Invalid signature" })
    return
  }
  if (!EVENT_ID.test(String(event.id))) {
    res.status(400).json({ code: "invalid_event", message: "Invalid event" })
    return
  }

  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  let claimed: boolean
  try {
    claimed = await orderAccess.claimStripeEvent(event.id, event.type)
  } catch {
    // Without the idempotency record we cannot promise exactly-once handling.
    log("error", "webhook.dedupe_unavailable", { event_id: event.id })
    res.status(500).json({ code: "unavailable", message: "Try again later" })
    return
  }
  if (!claimed) {
    log("info", "webhook.duplicate", {
      event_id: event.id,
      event_type: event.type,
    })
    res.status(200).json({ received: true, duplicate: true })
    return
  }
  const release = () =>
    orderAccess.releaseStripeEvent(event.id).catch(() => undefined)
  res.on("finish", () => {
    if (res.statusCode >= 300) {
      void release()
    }
  })

  // B134-09: refund events are ours alone (Medusa's route does not handle
  // them). A failed refund is recorded before the 200; any error answers
  // 500, the claim is released and Stripe redelivers.
  const refundFailure = refundFailureFromEvent(event as never)
  if (refundFailure !== undefined) {
    if (refundFailure === null) {
      log("info", "webhook.refund_event_ignored", {
        event_id: event.id,
        event_type: event.type,
      })
      res.status(200).json({ received: true })
      return
    }
    try {
      const out = await handleProviderRefundFailure(req.scope, refundFailure)
      log(out.handled ? "warn" : "info", "webhook.refund_failed", {
        event_id: event.id,
        event_type: event.type,
        provider_refund_id: refundFailure.id,
        refund_request_id: out.refund_request_id ?? null,
        handled: out.handled,
      })
      res.status(200).json({ received: true })
    } catch {
      log("error", "webhook.refund_failed_unrecorded", {
        event_id: event.id,
        provider_refund_id: refundFailure.id,
      })
      res.status(500).json({ code: "unavailable", message: "Try again later" })
    }
    return
  }

  const mapped = mapStripeEvent(event)
  const fields = {
    event_id: event.id,
    event_type: event.type,
    payment_session_id: mapped.session_id,
    order_ref: mapped.order_ref,
  }
  log("info", "webhook.accepted", {
    ...fields,
    action: mapped.action,
    reason: mapped.reason,
  })

  if (mapped.action === "captured") {
    try {
      const query = req.scope.resolve(
        ContainerRegistrationKeys.QUERY
      ) as unknown as Query
      const { data } = await query.graph({
        entity: "payment_session",
        fields: ["id", "provider_id", "amount", "currency_code", "data"],
        filters: { id: mapped.session_id },
      })
      const session = data[0]
      if (!session || session.provider_id !== STRIPE_CHECKOUT_PROVIDER_ID) {
        log("warn", "payment.orphaned", fields)
        res.status(200).json({ received: true })
        return
      }
      if (
        session.currency_code !== "eur" ||
        toCents(session.amount) !== mapped.amount_cents
      ) {
        log("warn", "payment.amount_mismatch", fields)
        res.status(200).json({ received: true })
        return
      }
      // AG6-03: the cart must still be what checkout start validated and
      // bound to this session; otherwise no order with the altered data.
      const cartId = session.data?.cart_id
      const check =
        typeof cartId === "string"
          ? await verifyBinding(query, orderAccess, cartId, session.id)
          : ({ ok: false, reason: "no_record" } as const)
      if (!check.ok) {
        log("warn", "payment.binding_mismatch", {
          ...fields,
          cart_id: cartId,
          reason: check.reason,
          where: "webhook",
        })
        if (typeof cartId === "string") {
          await flagAttention({
            orderAccess,
            eventBus: req.scope.resolve(Modules.EVENT_BUS, {
              allowUnregistered: true,
            }) as any,
            logger,
            cartId,
            paymentSessionId: session.id,
            reason: "binding_mismatch",
          })
        }
        res.status(200).json({ received: true })
        return
      }
    } catch {
      log("error", "webhook.lookup_failed", { event_id: event.id })
      res.status(500).json({ code: "unavailable", message: "Try again later" })
      return
    }
  }

  next()
}
