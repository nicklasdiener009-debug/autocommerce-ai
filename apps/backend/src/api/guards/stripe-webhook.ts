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
import { verifyStripeEventAny } from "../../modules/stripe-checkout/signature"
import { refundFailureFromEvent } from "../../modules/stripe-checkout/refund-events"
import { handleProviderRefundFailure } from "../../workflows/post-purchase/flows"
import {
  isDisputeEventType,
  isRefundEventType,
  mapDisputeEvent,
  mapRefundEvent,
  mapStripeEvent,
} from "../../modules/stripe-checkout/webhook"
import { recordStripeDispute } from "../../workflows/finance/disputes"
import { applyStripeRefundEvent } from "../../workflows/post-purchase/flows"
import { PostPurchaseError } from "../../lib/post-purchase/errors"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import { flagAttention, verifyBinding } from "../../lib/checkout/cart-binding"
import {
  stripeWebhookSecret,
  stripeWebhookSecretPrevious,
} from "../../modules/stripe-checkout/guard"
import { alertUnreconciled } from "../../modules/notifications/container"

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
 * 3. a paid event for a payment session Medusa no longer has and no cart of
 *    ours knows (no order access record for its order_ref): logs
 *    `payment.orphaned`, 200, nothing else happens;
 * 3b. a paid event for a payment session Medusa deleted (a reprice or
 *    refresh replaced it; Medusa hard-deletes it) whose order_ref names one
 *    of our carts (B171-01): the customer paid and no order can follow, so
 *    it logs `payment.session_gone`, marks the cart unreconciled and raises
 *    the operator alert plus the payment_uncertain ops exception
 *    (deduplicated per session); 200 once recorded, 500 (Stripe retries)
 *    when the notification store is unavailable;
 * 4. a paid event whose amount differs from the Medusa session amount: logs
 *    `payment.amount_mismatch`, 200, nothing else happens;
 * 4b. a paid event whose cart no longer matches the binding stored at
 *    checkout start (AG6-03): logs `payment.binding_mismatch`, marks the
 *    cart needs_attention, emits `ac.payment.unreconciled`, 200, no order;
 * 4c. a `charge.dispute.created|closed` event (B157-02) is booked in the
 *    finance ledger (idempotent per dispute id) and, when new, opens an ops
 *    exception; 200, never reaches Medusa's payment workflow, never refunds.
 *    A ledger failure answers 500 so Stripe retries;
 * 4d. refund events (B134-09): a failed refund is recorded here
 *    (`handleProviderRefundFailure`), 200; other refund events: 200;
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
    event = verifyStripeEventAny(
      (req as unknown as { rawBody?: Buffer }).rawBody,
      req.headers["stripe-signature"],
      // B132-08 (IR-W2-101 L7): the secret for the active key mode, plus the
      // B138-02 rotation secret (test mode only).
      [stripeWebhookSecret(), stripeWebhookSecretPrevious()]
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

  // Order matters (merge of B183-09 into B134-09): refund.failed and
  // charge.refund.updated go to the B183-09 handler (binding checks, settle and
  // fail paths, failed-after-succeeded escalation); only the remaining refund
  // event types (refund.updated) reach the B134-09 failure recorder below.
  // B183-09: refund.failed and charge.refund.updated update the refund
  // request now instead of waiting for the reconcile sweep. Never re-sends.
  let refundAlsoRecordFailure = false
  if (isRefundEventType(event.type)) {
    const refund = mapRefundEvent(event)
    log("info", "webhook.accepted", {
      event_id: event.id,
      event_type: event.type,
      refund_id: refund.refund_id,
      action: refund.action,
      reason: refund.action === "not_supported" ? refund.reason : undefined,
    })
    // DEC PR197-livemode: B183-09 applies test-mode refunds only. Anything it
    // does not map (live mode, odd shapes) that reports a failed refund goes
    // to the B134-09 recorder below, exactly as before; it is never dropped.
    if (refund.action !== "refund") {
      if (refundFailureFromEvent(event as never) != null) {
        refundAlsoRecordFailure = true
      } else {
        res.status(200).json({ received: true })
        return
      }
    }
    if (refund.action === "refund") {
      try {
        const out = await applyStripeRefundEvent(req.scope as any, {
          ...refund,
          recorder_follows: refundFailureFromEvent(event as never) != null,
        })
        log(out.result === "applied" ? "info" : "warn", "refund.webhook", {
          event_id: event.id,
          refund_id: refund.refund_id,
          refund_request_id: out.refund_request_id,
          result: out.result,
        })
        // A refund booked succeeded that Stripe now reports failed, or a
        // redelivery after a half-finished reversal (state already failed, so
        // B183-09 changes nothing): the B134-09 recorder below reverses the
        // booked refund and finishes the ledger (idempotent, retry-safe).
        refundAlsoRecordFailure =
          refundFailureFromEvent(event as never) != null &&
          (out.result === "failed_after_succeeded" || out.result === "ignored")
      } catch (err) {
        if (err instanceof PostPurchaseError) {
          // A definite refusal (bad id, state): a retry gives the same answer.
          log("warn", "refund.webhook_refused", {
            event_id: event.id,
            refund_id: refund.refund_id,
            code: err.code,
          })
          res.status(200).json({ received: true })
          return
        }
        // Fail closed: nothing is assumed; Stripe retries the delivery.
        log("error", "refund.webhook_failed", {
          event_id: event.id,
          refund_id: refund.refund_id,
          code: String((err as { code?: unknown })?.code ?? "unknown"),
        })
        res
          .status(500)
          .json({ code: "unavailable", message: "Try again later" })
        return
      }
    }
    if (!refundAlsoRecordFailure) {
      res.status(200).json({ received: true })
      return
    }
  }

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
    try {
      const query = req.scope.resolve(
        ContainerRegistrationKeys.QUERY
      ) as unknown as Query
      const { data } = await query.graph({
        entity: "payment_session",
        fields: [
          "id",
          "provider_id",
          "amount",
          "currency_code",
          "data",
          "deleted_at",
        ],
        filters: { id: mapped.session_id },
        withDeleted: true,
      })
      const session = data[0]
      if (session && session.provider_id !== STRIPE_CHECKOUT_PROVIDER_ID) {
        log("warn", "payment.orphaned", fields)
        res.status(200).json({ received: true })
        return
      }
      if (!session || session.deleted_at) {
        // B171-01: paid, but the session was replaced. Never silence: Medusa
        // cannot authorize a deleted session, so no order will ever follow.
        const [record] =
          typeof mapped.order_ref === "string"
            ? await orderAccess.listOrderAccesses({
                order_ref: mapped.order_ref,
              })
            : []
        const cartId: unknown = session?.data?.cart_id ?? record?.cart_id
        if (typeof cartId !== "string") {
          log("warn", "payment.orphaned", fields)
          res.status(200).json({ received: true })
          return
        }
        log("error", "payment.session_gone", { ...fields, cart_id: cartId })
        await orderAccess
          .markAttention(cartId, "unreconciled")
          .catch(() =>
            log("error", "attention.mark_failed", { cart_id: cartId })
          )
        const raised = await alertUnreconciled(
          req.scope as any,
          mapped.session_id!,
          "webhook_session_gone",
          { cart_id: cartId, amount_cents: mapped.amount_cents ?? null }
        )
        if (raised === "busy") {
          res
            .status(500)
            .json({ code: "unavailable", message: "Try again later" })
          return
        }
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
