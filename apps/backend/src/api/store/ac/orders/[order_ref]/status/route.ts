import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { ORDER_ACCESS_MODULE } from "../../../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../../../modules/order-access/service"
import {
  createStripeClient,
  stripeOptionsFromEnv,
} from "../../../../../../modules/stripe-checkout/client"
import { formatLog } from "../../../../../../lib/log"
import { checkoutOutcome } from "../../../../../../modules/stripe-checkout/webhook"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../../../../lib/checkout/constants"
import { flagAttention } from "../../../../../../lib/checkout/cart-binding"
import { maskEmail } from "../../../order-status"
import {
  customerActions,
  presentReturns,
  presentShipments,
} from "../../../../../../lib/order-status/view"
import { SUPPLIER_ORDER_MODULE } from "../../../../../../modules/supplier-order"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import { POST_PURCHASE_MODULE } from "../../../../../../modules/post-purchase"
import { readReturnState } from "../../../self-service/shared"
import { returnableLines } from "../../../../../../lib/self-service"
import { statusFailIpLimiter, statusFailRefLimiter } from "../../../rate-limits"
import {
  checkLimit,
  clientIpKey,
  sendRateLimited,
} from "../../../../../../lib/rate-limit"

/**
 * GET /store/ac/orders/:order_ref/status (first-shopping-journey.md section 7).
 * Header x-ac-order-token (the checkout token, or the signed link token `l1.…` from the order e-mails, AG-016-05). Unknown ref, missing token and wrong token all give
 * the same 404. `needs_attention`: Stripe captured the payment but no order
 * exists after PAYMENT_UNRECONCILED_MINUTES (AG6-01).
 */

type State =
  "pending" | "paid" | "failed" | "expired" | "canceled" | "needs_attention"

/**
 * Minutes after Stripe's capture without an order before the status becomes
 * `needs_attention` and `payment.unreconciled` is logged (code review AG6-01).
 * Read per request; PAYMENT_UNRECONCILED_MINUTES, default 10.
 */
export function unreconciledAfterSeconds(): number {
  const raw = process.env.PAYMENT_UNRECONCILED_MINUTES
  const minutes = raw === undefined || raw === "" ? 10 : Number(raw)
  return Math.max(0, Number.isFinite(minutes) ? minutes : 10) * 60
}

/**
 * When the payment was made: the PaymentIntent is created when the customer
 * confirms on the hosted page; fall back to the Checkout Session itself.
 */
function paidAtSeconds(cs: any): number | null {
  const pi = cs?.payment_intent
  const created =
    pi && typeof pi === "object" && typeof pi.created === "number"
      ? pi.created
      : cs?.created
  return typeof created === "number" ? created : null
}

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

const NOT_FOUND = { code: "not_found", message: "Order not found" }

function num(v: unknown): number | null {
  if (v === null || v === undefined) {
    return null
  }
  const n =
    typeof v === "object" && v !== null && "numeric" in v
      ? (v as any).numeric
      : Number(v)
  return Number.isFinite(n) ? n : null
}

async function loadOrder(query: Query, cartId: string) {
  const { data: links } = await query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: cartId },
  })
  const orderId = links[0]?.order_id
  if (!orderId) {
    return null
  }
  const { data } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "display_id",
      "created_at",
      "sales_channel_id",
      "email",
      "currency_code",
      "subtotal",
      "shipping_total",
      "tax_total",
      "total",
      "items.title",
      "items.variant_title",
      "items.quantity",
      "items.unit_price",
      "items.total",
      "shipping_address.first_name",
      "shipping_address.last_name",
      "shipping_address.city",
      "shipping_address.country_code",
      "payment_collections.status",
      "payment_collections.payments.captured_at",
      "payment_collections.payments.provider_id",
    ],
    filters: { id: orderId },
  })
  return data[0] ?? null
}

function isCaptured(order: any): boolean {
  const collections: any[] = order?.payment_collections ?? []
  return collections.some(
    (pc) =>
      pc?.status === "completed" &&
      (pc.payments ?? []).some(
        (p: any) =>
          p?.provider_id === STRIPE_CHECKOUT_PROVIDER_ID && p?.captured_at
      )
  )
}

export function presentOrder(order: any) {
  const a = order.shipping_address ?? {}
  return {
    display_id: order.display_id,
    created_at: order.created_at,
    currency_code: order.currency_code,
    items: (order.items ?? []).map((i: any) => ({
      title: i.title,
      variant_title: i.variant_title ?? null,
      quantity: num(i.quantity),
      unit_price: num(i.unit_price),
      total: num(i.total),
    })),
    subtotal: num(order.subtotal),
    shipping_total: num(order.shipping_total),
    tax_total: num(order.tax_total),
    total: num(order.total),
    shipping_address: {
      name: [a.first_name, a.last_name].filter(Boolean).join(" "),
      city: a.city ?? null,
      country_code: a.country_code ?? null,
    },
    email: maskEmail(order.email),
  }
}

/**
 * Shipments with tracking and the requests the customer may start
 * (AG-016-05). Best effort: when either module fails the paid status is still
 * answered, without these fields, and the failure is logged without ids of
 * the customer.
 */
async function fulfilmentView(req: MedusaRequest, order: any, logger: any) {
  let rows: any[] = []
  let opsStatus: string | null = null
  let known = true
  try {
    const supplier = req.scope.resolve(SUPPLIER_ORDER_MODULE) as any
    rows = await supplier.listShipments(
      { order_id: order.id },
      { take: 20, order: { created_at: "ASC" } }
    )
  } catch (e) {
    known = false
    logger.warn(
      formatLog("order-status", "shipments_unavailable", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
  }
  try {
    const ops = req.scope.resolve(ORDER_OPS_MODULE) as any
    const store = (order.sales_channel_id as string | undefined) ?? ""
    opsStatus = (await ops.get(order.id, store)).status
  } catch (e) {
    if ((e as { code?: string })?.code !== "not_found") {
      known = false
      logger.warn(
        formatLog("order-status", "order_ops_unavailable", {
          code: (e as { code?: string })?.code ?? "unknown",
        })
      )
    }
  }
  let returnRows: any[] = []
  let returnableUnits: number | null = null
  const refundStates = new Map<string, string>()
  try {
    const store = (order.sales_channel_id as string | undefined) ?? ""
    if (store) {
      const state = await readReturnState(req.scope, store, order.id)
      returnRows = state.returns
      if (state.items.length > 0)
        returnableUnits = returnableLines(state.items, state.returns).reduce(
          (n, l) => n + l.returnable_quantity,
          0
        )
      if (returnRows.some((r) => r.refund_request_id)) {
        const refunds = await (
          req.scope.resolve(POST_PURCHASE_MODULE) as any
        ).listRefunds({ store_id: store, order_id: order.id, limit: 50 })
        for (const f of refunds) refundStates.set(f.id, f.status)
      }
    }
  } catch (e) {
    logger.warn(
      formatLog("order-status", "returns_unavailable", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
  }
  const shipments = presentShipments(rows)
  return {
    shipments,
    returns: presentReturns(returnRows, refundStates),
    actions: known
      ? customerActions(opsStatus, shipments, returnableUnits)
      : { can_cancel: false, can_return: false, cancellation_requested: false },
  }
}

/** No order yet: derive the state from the cart's current Checkout Session. */
async function stateWithoutOrder(
  query: Query,
  cartId: string,
  logger: any,
  flag: (paymentSessionId: string) => Promise<unknown>
): Promise<State> {
  const { data } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "payment_collection.payment_sessions.id",
      "payment_collection.payment_sessions.provider_id",
      "payment_collection.payment_sessions.data",
    ],
    filters: { id: cartId },
  })
  const sessions: any[] = data[0]?.payment_collection?.payment_sessions ?? []
  const session = sessions.find(
    (ps) => ps?.provider_id === STRIPE_CHECKOUT_PROVIDER_ID
  )
  if (!session) {
    // The cart changed after checkout started (sessions deleted and their
    // Checkout Sessions expired by the provider).
    return "canceled"
  }
  const stripe = createStripeClient(stripeOptionsFromEnv())
  const checkoutSessionId = session.data?.checkout_session_id
  if (!stripe || typeof checkoutSessionId !== "string") {
    return "pending"
  }
  try {
    const cs = await stripe.checkout.sessions.retrieve(checkoutSessionId, {
      expand: ["payment_intent"],
    })
    const outcome = checkoutOutcome(cs, {
      session_id: session.id,
      amount_cents: session.data?.amount_cents,
    })
    if (outcome === "captured") {
      // Paid at Stripe but no order: normally the webhook is still being
      // processed. If that lasts too long the cart could not be completed
      // (e.g. stock ran out): a person must handle it (no automatic refund).
      const paidAt = paidAtSeconds(cs)
      const now = Math.floor(Date.now() / 1000)
      if (paidAt !== null && now - paidAt >= unreconciledAfterSeconds()) {
        logger.warn(
          formatLog("order-status", "payment.unreconciled", {
            cart_id: cartId,
            payment_session_id: session.id,
            checkout_session_id: checkoutSessionId,
          })
        )
        // Marks the cart once and emits ac.payment.unreconciled once
        // (checkout-hardening.md section 1.6), however often the page polls.
        await flag(session.id)
        return "needs_attention"
      }
      return "pending"
    }
    switch (outcome) {
      case "canceled":
        return "expired"
      case "failed":
      case "error":
        return "failed"
      default:
        return "pending"
    }
  } catch (e) {
    logger.warn(
      formatLog("order-status", "stripe_unavailable", {
        code: (e as { code?: string })?.code ?? "unknown",
      })
    )
    return "pending"
  }
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const query = req.scope.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const orderRef = req.params.order_ref
  const token = req.get("x-ac-order-token")

  const cartId = await orderAccess.resolveAccess(orderRef, token)
  if (!cartId) {
    // B-01: only failed lookups count, so valid tokens are never throttled
    // even though every customer arrives through the storefront server's IP.
    // R-024: shared in Redis, per IP and per order_ref; fail closed.
    const checks = [
      checkLimit(statusFailIpLimiter, clientIpKey(req), logger),
      checkLimit(statusFailRefLimiter, String(orderRef ?? ""), logger),
    ]
    const decisions = await Promise.all(checks)
    const refused = decisions.filter((d) => !d.allowed)
    if (refused.length) {
      sendRateLimited(
        res,
        Math.max(...refused.map((d) => (d.allowed ? 0 : d.retryAfterSeconds)))
      )
      return
    }
    res.status(404).json(NOT_FOUND)
    return
  }

  const order = await loadOrder(query, cartId)
  if (order) {
    if (isCaptured(order)) {
      res.status(200).json({
        state: "paid",
        order: presentOrder(order),
        ...(await fulfilmentView(req, order, logger)),
      })
      return
    }
    res.status(200).json({ state: "pending" })
    return
  }
  // AG6-03: a paid session whose cart changed after start never becomes an
  // order; a person handles it, without waiting for the AG6-01 threshold.
  // B171-01: the same for a paid session that was deleted (marked
  // unreconciled by the webhook pre-check): never "canceled" after payment.
  const record = await orderAccess.findByCart(cartId)
  if (record?.attention_reason) {
    res.status(200).json({ state: "needs_attention" })
    return
  }
  const state = await stateWithoutOrder(query, cartId, logger, (psId) =>
    flagAttention({
      orderAccess,
      eventBus: req.scope.resolve(Modules.EVENT_BUS, {
        allowUnregistered: true,
      }) as any,
      logger,
      cartId,
      paymentSessionId: psId,
      reason: "unreconciled",
    })
  )
  res.status(200).json({ state })
}
