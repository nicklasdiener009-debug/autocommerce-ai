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
import {
  isDisputeEventType,
  isRefundEventType,
  mapDisputeEvent,
  mapRefundEvent,
  mapStripeEvent,
} from "../../modules/stripe-checkout/webhook"
import { recordStripeDispute } from "../../workflows/finance/disputes"
import { handleProviderRefundFailed } from "../../workflows/post-purchase/flows"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import {
  isReplayableType,
  relatedRef,
  type DeadLetterReason,
} from "../../modules/stripe-checkout/dead-letter"
import { flagAttention, verifyBinding } from "../../lib/checkout/cart-binding"

export const STRIPE_WEBHOOK_PATH =
  "/hooks/payment/stripe-checkout_stripe-checkout"

/**
 * Raw-body limit for the Stripe webhook route (B115-05, B112-04 O1). Without
 * it Express's 100 KB JSON default applies, and a larger Stripe event would
 * get 413 and be retried until Stripe gives up. Checkout events are a few KB;
 * 1 MB leaves room for large events (GUESS: Stripe publishes no hard maximum)
 * while still bounding memory. Over the limit: 413 before the guard runs.
 * It sits on a STATIC entry for STRIPE_WEBHOOK_PATH (middlewares.ts): Medusa
 * core registers its own `/hooks/payment/:provider` body parser, and the
 * body-parser lookup takes the first match with static paths before params,
 * so a limit on the params entry would lose to core's (IR-W2-113 M2).
 */
export const STRIPE_WEBHOOK_BODY_LIMIT = "1mb"

/** Matcher of Medusa's own payment webhook route (all providers). */
export const PAYMENT_WEBHOOK_MATCHER = "/hooks/payment/:provider"

const OUR_PROVIDER_ID = STRIPE_WEBHOOK_PATH.slice("/hooks/payment/".length)

/**
 * Express routes match case-insensitively (IR-W2-113 M1), so the prefix is
 * matched without case too.
 */
const PROVIDER_SEGMENT = /^\/hooks\/payment\/([^/?#]+)\/?(?:[?#].*)?$/i

/**
 * True when a decoded `:provider` value names our Stripe provider. Medusa
 * adds `pp_` when it is missing and looks the id up exactly; this check is
 * case-insensitive on purpose (fail closed: a guarded look-alike costs
 * nothing, an unguarded one skips the checks).
 */
export function isStripeProviderId(raw: unknown): boolean {
  if (typeof raw !== "string") return false
  let id = raw.toLowerCase()
  if (id.startsWith("pp_")) id = id.slice(3)
  return id === OUR_PROVIDER_ID
}

/**
 * True when a request URL reaches Medusa's webhook route for our Stripe
 * provider (B123-05): any case, `pp_` prefix, percent-encoding, one
 * trailing slash.
 */
export function isStripeWebhookUrl(url: string | undefined): boolean {
  const m = PROVIDER_SEGMENT.exec(String(url ?? ""))
  if (!m) return false
  try {
    return isStripeProviderId(decodeURIComponent(m[1]))
  } catch {
    return false
  }
}

/**
 * Our provider, by Express's own decoded `:provider` param (what the route
 * will use) or, when params are missing, by the URL; either one is enough.
 */
export function isStripeWebhookRequest(req: {
  params?: Record<string, unknown>
  originalUrl?: string
  url?: string
}): boolean {
  return (
    isStripeProviderId(req.params?.provider) ||
    isStripeWebhookUrl(req.originalUrl ?? req.url)
  )
}

/** Path of the request URL without query or fragment. */
const pathOf = (req: { originalUrl?: string; url?: string }) =>
  String(req.originalUrl ?? req.url ?? "").split(/[?#]/)[0]

/**
 * Runs on Medusa's payment webhook route for every provider. Other providers
 * pass through unchanged. For ours, only the exact canonical path is served
 * (IR-W2-113 M1): Stripe only ever calls STRIPE_WEBHOOK_PATH, so any other
 * spelling (case, `pp_`, percent-encoding, trailing slash) gets 404
 * `non_canonical_webhook_url` before any handler, and the canonical path runs
 * the full guard. Registered once, so the guard never runs twice.
 */
export async function stripeWebhookRouteGuard(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  if (!isStripeWebhookRequest(req as any)) return next()
  if (pathOf(req as any) !== STRIPE_WEBHOOK_PATH) {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
    logger.warn(
      formatLog("stripe-webhook", "webhook.rejected", {
        reason: "non_canonical_webhook_url",
      })
    )
    res.status(404).json({
      code: "non_canonical_webhook_url",
      message: "Not found",
    })
    return
  }
  return stripeWebhookGuard(req, res, next)
}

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
 * 4c. a `charge.dispute.created|closed` event (B157-02) is booked in the
 *    finance ledger (idempotent per dispute id) and, when new, opens an ops
 *    exception; 200, never reaches Medusa's payment workflow, never refunds.
 *    A ledger failure answers 500 so Stripe retries;
 * 4d. a refund event (`refund.failed|updated`, `charge.refund.updated`,
 *    B167-02) whose refund ended failed or canceled and carries our refund
 *    request metadata fails that refund request (and corrects its ledger
 *    booking when it had succeeded) and opens a `refund_failed` exception;
 *    200, never reaches Medusa's payment workflow, never sends a refund.
 *    Any failure answers 500 so Stripe retries (every step is idempotent);
 * 5. otherwise Medusa's route emits the event for processPaymentWorkflow.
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
    } else {
      // This delivery was processed: an earlier failed delivery's letter
      // must not be replayed on top of it (B170-01, IR-200 M1).
      void orderAccess
        .supersedeDeadLetter(event.id)
        .catch(() =>
          log("warn", "dead_letter.supersede_failed", { event_id: event.id })
        )
    }
  })

  if (isDisputeEventType(event.type)) {
    const dispute = mapDisputeEvent(event)
    log("info", "webhook.accepted", {
      event_id: event.id,
      event_type: event.type,
      dispute_id: dispute.dispute_id,
      action: dispute.action,
      reason: dispute.action === "not_supported" ? dispute.reason : undefined,
    })
    if (dispute.action !== "dispute") {
      res.status(200).json({ received: true })
      return
    }
    try {
      await recordStripeDispute(req.scope as any, dispute)
    } catch (err) {
      log("error", "dispute.record_failed", {
        event_id: event.id,
        dispute_id: dispute.dispute_id,
        code: String((err as { code?: unknown })?.code ?? "unknown"),
      })
      await keepDeadLetter(req, event, "processing_failed")
      res.status(500).json({ code: "unavailable", message: "Try again later" })
      return
    }
    res.status(200).json({ received: true })
    return
  }

  if (isRefundEventType(event.type)) {
    const refund = mapRefundEvent(event)
    log("info", "webhook.accepted", {
      event_id: event.id,
      event_type: event.type,
      provider_refund_id: refund.provider_refund_id,
      action: refund.action,
      reason: refund.action === "ignored" ? refund.reason : undefined,
    })
    if (refund.action !== "refund_failed") {
      res.status(200).json({ received: true })
      return
    }
    try {
      const r = await handleProviderRefundFailed(req.scope as any, refund)
      log("info", "refund.provider_failed", {
        event_id: event.id,
        refund_request_id: r.refund_request_id,
        provider_refund_id: refund.provider_refund_id,
        outcome: r.outcome,
      })
    } catch (err) {
      log("error", "refund.provider_failed_error", {
        event_id: event.id,
        provider_refund_id: refund.provider_refund_id,
        code: String((err as { code?: unknown })?.code ?? "unknown"),
      })
      await keepDeadLetter(req, event, "processing_failed")
      res.status(500).json({ code: "unavailable", message: "Try again later" })
      return
    }
    res.status(200).json({ received: true })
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
    let verdict: CaptureVerdict
    try {
      verdict = await evaluateCapture(req.scope, orderAccess, mapped, fields)
    } catch {
      log("error", "webhook.lookup_failed", { event_id: event.id })
      await keepDeadLetter(req, event, "processing_failed")
      res.status(500).json({ code: "unavailable", message: "Try again later" })
      return
    }
    if (verdict !== "ok") {
      await keepDeadLetter(req, event, verdict)
      res.status(200).json({ received: true })
      return
    }
  }

  next()
}

export type CaptureVerdict =
  "ok" | "orphaned" | "amount_mismatch" | "binding_mismatch"

/**
 * The checks a paid event must pass before Medusa may create the order
 * (session exists, amount equal, cart still bound). Shared by the webhook and
 * the dead-letter replay (B167-03), so a replay can never skip them. Logs the
 * same events as before and flags the cart on a binding mismatch. Throws when
 * a lookup fails (caller answers 500).
 */
export async function evaluateCapture(
  scope: MedusaRequest["scope"],
  orderAccess: OrderAccessModuleService,
  mapped: ReturnType<typeof mapStripeEvent>,
  fields: Record<string, unknown>
): Promise<CaptureVerdict> {
  const logger = scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const log = (
    level: keyof Logger,
    event: string,
    f: Record<string, unknown>
  ) => logger[level](formatLog("stripe-webhook", event, f))
  const query = scope.resolve(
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
    return "orphaned"
  }
  if (
    session.currency_code !== "eur" ||
    toCents(session.amount) !== mapped.amount_cents
  ) {
    log("warn", "payment.amount_mismatch", fields)
    return "amount_mismatch"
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
        eventBus: scope.resolve(Modules.EVENT_BUS, {
          allowUnregistered: true,
        }) as any,
        logger,
        cartId,
        paymentSessionId: session.id,
        reason: "binding_mismatch",
      })
    }
    return "binding_mismatch"
  }
  return "ok"
}

/**
 * Stores a verified event for admin replay. Best effort: a storage failure is
 * logged (event id only) and never changes the answer to Stripe.
 */
async function keepDeadLetter(
  req: MedusaRequest,
  event: { id: string; type: string } & Record<string, any>,
  reason: DeadLetterReason
): Promise<void> {
  if (!isReplayableType(event.type)) return
  try {
    const raw = (req as unknown as { rawBody?: Buffer | string }).rawBody
    if (!raw) return
    const orderAccess =
      req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
    await orderAccess.storeDeadLetter({
      id: event.id,
      event_type: event.type,
      reason,
      related_ref: relatedRef(event as any),
      raw_body: Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw),
    })
  } catch {
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
    logger.error(
      formatLog("stripe-webhook", "dead_letter.store_failed", {
        event_id: event.id,
      })
    )
  }
}
