import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../api/store/ac/constants"
import {
  createStripeClient,
  stripeOptionsFromEnv,
} from "../stripe-checkout/client"
import { formatLog } from "../stripe-checkout/log"
import { checkoutOutcome } from "../stripe-checkout/webhook"
import { AC_NOTIFICATIONS_MODULE } from "."
import type { DispatchDeps, Prepared } from "./dispatch"
import { enqueueAndAttempt } from "./dispatch"
import type AcNotificationsModuleService from "./service"
import {
  emailLocale,
  OPS_PAYMENT_UNRECONCILED,
  ORDER_CONFIRMATION,
  type OpsUnreconciledData,
  type OrderEmailData,
} from "./templates"

/**
 * Medusa wiring for dispatch.ts (docs/architecture/order-notifications.md).
 * Recipient and content come from Medusa at send time; the customer email is
 * sent only for an order whose payment was captured through the
 * stripe-checkout provider, which only the signature-verified webhook path
 * produces (first-shopping-journey.md section 6). The Stripe success URL
 * never reaches this code.
 */

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/
const SESSION_ID = /^payses_[A-Za-z0-9]{1,60}$/

function num(v: unknown): number {
  const n =
    typeof v === "object" && v !== null && "numeric" in v
      ? (v as any).numeric
      : Number(v)
  return Number.isFinite(n) ? n : 0
}

/** Same rule as the order status route: paid = captured via stripe-checkout. */
export function isCapturedOrder(order: any): boolean {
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

export async function prepareOrderConfirmation(
  query: Query,
  orderId: string
): Promise<Prepared> {
  const { data } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "display_id",
      "email",
      "locale",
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
      "shipping_address.country_code",
      "payment_collections.status",
      "payment_collections.payments.captured_at",
      "payment_collections.payments.provider_id",
    ],
    filters: { id: orderId },
  })
  const order = data[0]
  if (!order) {
    return { kind: "skip", reason: "order_not_found" }
  }
  if (!isCapturedOrder(order)) {
    // Not paid through the verified webhook path (yet). An order created any
    // other way (e.g. an admin draft order) never gets this email.
    return { kind: "not_ready", reason: "not_paid" }
  }
  if (typeof order.email !== "string" || !EMAIL.test(order.email)) {
    return { kind: "skip", reason: "invalid_recipient" }
  }
  const payload: OrderEmailData = {
    locale: emailLocale(order.locale, order.shipping_address?.country_code),
    display_id: order.display_id,
    currency_code: String(order.currency_code ?? "eur"),
    items: (order.items ?? []).map((i: any) => ({
      title: String(i.title ?? ""),
      variant_title: i.variant_title ? String(i.variant_title) : null,
      quantity: num(i.quantity),
      unit_price: num(i.unit_price),
      total: num(i.total),
    })),
    subtotal: num(order.subtotal),
    shipping_total: num(order.shipping_total),
    tax_total: num(order.tax_total),
    total: num(order.total),
  }
  return {
    kind: "ready",
    to: order.email,
    data: payload as unknown as Record<string, unknown>,
  }
}

async function orderIdForCart(
  query: Query,
  cartId: string
): Promise<string | null> {
  const { data } = await query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: cartId },
  })
  return data[0]?.order_id ?? null
}

export async function prepareOpsUnreconciled(
  query: Query,
  paymentSessionId: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<Prepared> {
  const to = env.NOTIFY_OPERATOR_EMAIL
  if (!to || !EMAIL.test(to)) {
    return { kind: "skip", reason: "no_operator_address" }
  }
  const { data } = await query.graph({
    entity: "payment_session",
    fields: [
      "id",
      "amount",
      "currency_code",
      "payment_collection_id",
      "payment.id",
      "payment.captured_at",
    ],
    filters: { id: paymentSessionId },
  })
  const session = data[0]
  if (!session) {
    return { kind: "skip", reason: "session_not_found" }
  }
  const { data: links } = await query.graph({
    entity: "cart_payment_collection",
    fields: ["cart_id"],
    filters: { payment_collection_id: session.payment_collection_id },
  })
  const cartId = links[0]?.cart_id
  if (!cartId) {
    return { kind: "skip", reason: "cart_not_found" }
  }
  if (await orderIdForCart(query, cartId)) {
    // Reconciled in the meantime (e.g. a late webhook completed the cart).
    return { kind: "skip", reason: "reconciled" }
  }
  const capturedAt = session.payment?.captured_at
  const payload: OpsUnreconciledData = {
    cart_id: cartId,
    payment_session_id: session.id,
    payment_id: session.payment?.id ?? null,
    captured_at: capturedAt ? new Date(capturedAt).toISOString() : null,
    amount: session.amount === undefined ? null : num(session.amount),
    currency_code: session.currency_code ?? null,
    source: "worker",
  }
  return {
    kind: "ready",
    to,
    data: payload as unknown as Record<string, unknown>,
  }
}

export function dispatchDeps(container: MedusaContainer): DispatchDeps {
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const store = container.resolve<AcNotificationsModuleService>(
    AC_NOTIFICATIONS_MODULE
  )
  const notifications = container.resolve(Modules.NOTIFICATION)
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  return {
    store: {
      ensureDispatch: (t, s) => store.ensureDispatch(t, s),
      claim: (id, lease) => store.claim(id, lease),
      listDueIds: (limit) => store.listDueIds(limit),
      markSent: (id, ext) => store.markSent(id, ext),
      markRetry: (id, r, at) => store.markRetry(id, r, at),
      markFinal: (id, st, r) => store.markFinal(id, st, r),
    },
    prepare: async (template, subjectId) => {
      switch (template) {
        case ORDER_CONFIRMATION:
          return prepareOrderConfirmation(query, subjectId)
        case OPS_PAYMENT_UNRECONCILED:
          return prepareOpsUnreconciled(query, subjectId)
        default:
          return { kind: "skip", reason: "unknown_template" }
      }
    },
    send: async ({ to, template, data, idempotency_key }) => {
      // Medusa's Notification Module keeps its own record per idempotency
      // key: a key that already succeeded is not sent again, a failed one is.
      await notifications.createNotifications({
        to,
        channel: "email",
        template,
        data,
        idempotency_key,
      })
      const [record] = await notifications.listNotifications(
        // idempotency_key is a column, but not in Medusa's filter type
        { idempotency_key } as Record<string, unknown>,
        { select: ["id", "external_id", "status"], take: 1 }
      )
      return { external_id: (record as any)?.external_id ?? null }
    },
    logger,
  }
}

/** Entry point for the paid-order subscriber. Never throws. */
export async function sendOrderConfirmation(
  container: MedusaContainer,
  orderId: string
) {
  return enqueueAndAttempt(dispatchDeps(container), ORDER_CONFIRMATION, orderId)
}

/**
 * Entry point for an unreconciled payment (event subscriber and detection
 * job). Deduplicated per Medusa payment session. Never throws.
 */
export async function alertUnreconciled(
  container: MedusaContainer,
  paymentSessionId: string,
  source: string
) {
  if (!SESSION_ID.test(paymentSessionId)) {
    return "skipped" as const
  }
  const deps = dispatchDeps(container)
  const result = await enqueueAndAttempt(
    deps,
    OPS_PAYMENT_UNRECONCILED,
    paymentSessionId
  )
  if (result !== "duplicate") {
    deps.logger.warn(
      formatLog("notifications", "payment.unreconciled", {
        payment_session_id: paymentSessionId,
        source,
      })
    )
  }
  return result
}

/** Same threshold as the order status route (PAYMENT_UNRECONCILED_MINUTES). */
export function unreconciledThresholdSeconds(
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.PAYMENT_UNRECONCILED_MINUTES
  const minutes = raw === undefined || raw === "" ? 10 : Number(raw)
  return Math.max(0, Number.isFinite(minutes) ? minutes : 10) * 60
}

/** Look back this far (Checkout Sessions expire within 24 hours). */
export const DETECTION_WINDOW_SECONDS = 2 * 24 * 3600
/** At most this many Stripe lookups per run. */
export const DETECTION_MAX_LOOKUPS = 50

type StripeLookup = (checkoutSessionId: string) => Promise<any>

function defaultStripeLookup(): StripeLookup | null {
  const stripe = createStripeClient(stripeOptionsFromEnv())
  return stripe
    ? (id) =>
        stripe.checkout.sessions.retrieve(id, { expand: ["payment_intent"] })
    : null
}

/** When the customer paid: the PaymentIntent's creation, else the session's. */
function paidAtMs(cs: any): number | null {
  const pi = cs?.payment_intent
  const created =
    pi && typeof pi === "object" && typeof pi.created === "number"
      ? pi.created
      : cs?.created
  return typeof created === "number" ? created * 1000 : null
}

/**
 * Finds payments captured at Stripe with no Medusa order after
 * PAYMENT_UNRECONCILED_MINUTES and raises one operator alert per payment
 * session. Two cases: Medusa recorded the capture but cart completion failed;
 * or Medusa's session is still pending while Stripe shows it paid (completion
 * failed and was rolled back, or the webhook never arrived). Detection only:
 * read-only Stripe lookups, it never completes a cart or changes payment
 * state (that stays with the webhook and the poller).
 */
export async function detectUnreconciledPayments(
  container: MedusaContainer,
  nowMs = Date.now(),
  lookup: StripeLookup | null = defaultStripeLookup()
): Promise<string[]> {
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const store = container.resolve<AcNotificationsModuleService>(
    AC_NOTIFICATIONS_MODULE
  )
  const thresholdMs = unreconciledThresholdSeconds() * 1000
  const since = new Date(nowMs - DETECTION_WINDOW_SECONDS * 1000)
  const { data: sessions } = await query.graph({
    entity: "payment_session",
    fields: [
      "id",
      "data",
      "amount",
      "payment_collection_id",
      "payment.captured_at",
    ],
    filters: {
      provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
      created_at: { $gte: since },
    },
    pagination: { take: 500 },
  })
  if (!sessions.length) {
    return []
  }
  const { data: links } = await query.graph({
    entity: "cart_payment_collection",
    fields: ["cart_id", "payment_collection_id"],
    filters: {
      payment_collection_id: sessions.map((p) => p.payment_collection_id),
    },
  })
  const cartByCollection = new Map(
    links.map((l) => [l.payment_collection_id, l.cart_id])
  )
  const cartIds = [...new Set(links.map((l) => l.cart_id))]
  const { data: orders } = cartIds.length
    ? await query.graph({
        entity: "order_cart",
        fields: ["cart_id"],
        filters: { cart_id: cartIds },
      })
    : { data: [] as any[] }
  const withOrder = new Set(orders.map((o) => o.cart_id))
  const candidates = sessions.filter((ps) => {
    const cartId = cartByCollection.get(ps.payment_collection_id)
    return cartId && !withOrder.has(cartId)
  })
  if (!candidates.length) {
    return []
  }
  const done = await store.listNotificationDispatches({
    template: OPS_PAYMENT_UNRECONCILED,
    subject_id: candidates.map((c) => c.id),
  })
  const alreadyAlerted = new Set(done.map((d) => d.subject_id))

  const alerted: string[] = []
  let lookups = 0
  for (const ps of candidates) {
    if (alreadyAlerted.has(ps.id)) {
      continue
    }
    let paidAt: number | null = null
    const captured = ps.payment?.captured_at
    if (captured) {
      paidAt = new Date(captured).getTime()
    } else {
      const csId = ps.data?.checkout_session_id
      if (
        !lookup ||
        typeof csId !== "string" ||
        lookups >= DETECTION_MAX_LOOKUPS
      ) {
        continue
      }
      lookups += 1
      try {
        const cs = await lookup(csId)
        const outcome = checkoutOutcome(cs, {
          session_id: ps.id,
          amount_cents: ps.data?.amount_cents,
        })
        if (outcome !== "captured") {
          continue
        }
        paidAt = paidAtMs(cs)
      } catch {
        continue
      }
    }
    if (paidAt === null || nowMs - paidAt < thresholdMs) {
      continue
    }
    const r = await alertUnreconciled(container, ps.id, "job")
    if (r !== "duplicate") {
      alerted.push(ps.id)
    }
  }
  return alerted
}
