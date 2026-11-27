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
      markSent: (id, a, ext) => store.markSent(id, a, ext),
      markRetry: (id, a, r, at) => store.markRetry(id, a, r, at),
      markFinal: (id, a, st, r) => store.markFinal(id, a, st, r),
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
      // One Medusa notification record per attempt (idempotency_key carries
      // the attempt number). createNotifications throws when the provider
      // fails; anything but a fresh `success` record counts as not sent.
      const created = (await notifications.createNotifications({
        to,
        channel: "email",
        template,
        data,
        idempotency_key,
      })) as unknown as { status?: string; external_id?: string | null }
      if (created?.status !== "success") {
        throw new Error("ac-mail:not_confirmed")
      }
      return { external_id: created.external_id ?? null }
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
/** Sessions read per page, and the most pages per run. */
const DETECTION_PAGE = 500
const DETECTION_MAX_PAGES = 10
/**
 * Re-check backoff for a session Stripe showed as not (yet) paid, by number
 * of checks so far: 5, 10, 20, 40, then every 60 minutes (AG7-03).
 */
export const RECHECK_SECONDS = [300, 600, 1200, 2400, 3600]

export function recheckAfterSeconds(checks: number): number {
  const i = Math.min(Math.max(checks, 1), RECHECK_SECONDS.length) - 1
  return RECHECK_SECONDS[i]
}

/**
 * Outcomes that cannot turn into a capture later. "captured" is not listed:
 * it becomes final only once the alert's dispatch row exists (AG7-12), so a
 * failed enqueue is retried on the next run.
 */
const FINAL_OUTCOMES = new Set(["canceled", "failed", "error"])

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
 *
 * Fairness (security review S3-06, code review AG7-03): sessions are read
 * oldest first; each Stripe result is remembered in ac_payment_check, so a
 * session Stripe showed expired, failed or not bound is never looked up
 * again, and a still-open one only after its re-check backoff. Within the 50
 * lookups per run, never-checked sessions come first (oldest first), then due
 * re-checks (least recently checked first), so a flood of open sessions
 * cannot hide a new paid one for long.
 */
export async function detectUnreconciledPayments(
  container: MedusaContainer,
  nowMs = Date.now(),
  lookup: StripeLookup | null = defaultStripeLookup(),
  alert: (
    container: MedusaContainer,
    paymentSessionId: string,
    source: string
  ) => Promise<string> = alertUnreconciled
): Promise<string[]> {
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const store = container.resolve<AcNotificationsModuleService>(
    AC_NOTIFICATIONS_MODULE
  )
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const thresholdMs = unreconciledThresholdSeconds() * 1000
  const since = new Date(nowMs - DETECTION_WINDOW_SECONDS * 1000)

  const sessions: any[] = []
  for (let page = 0; page < DETECTION_MAX_PAGES; page++) {
    const { data } = await query.graph({
      entity: "payment_session",
      fields: [
        "id",
        "data",
        "created_at",
        "payment_collection_id",
        "payment.captured_at",
      ],
      filters: {
        provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
        created_at: { $gte: since },
      },
      pagination: {
        skip: page * DETECTION_PAGE,
        take: DETECTION_PAGE,
        order: { created_at: "ASC", id: "ASC" },
      },
    })
    sessions.push(...data)
    if (data.length < DETECTION_PAGE) {
      break
    }
    if (page === DETECTION_MAX_PAGES - 1) {
      logger.warn(
        formatLog("notifications", "detection.truncated", {
          sessions: sessions.length,
        })
      )
    }
  }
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
  const ids = candidates.map((c) => c.id)
  const [done, checks] = await Promise.all([
    store.listNotificationDispatches({
      template: OPS_PAYMENT_UNRECONCILED,
      subject_id: ids,
    }),
    store.listPaymentChecks({ id: ids }),
  ])
  const alreadyAlerted = new Set(done.map((d) => d.subject_id))
  const checkById = new Map(checks.map((c) => [c.id, c]))

  const alerted: string[] = []
  /** Returns false when the alert could not be recorded (store busy). */
  const raise = async (id: string): Promise<boolean> => {
    const r = await alert(container, id, "job")
    if (r === "busy") {
      return false
    }
    if (r !== "duplicate") {
      alerted.push(id)
    }
    return true
  }

  // 1. Captures Medusa recorded: no lookup needed.
  const toLookUp: any[] = []
  for (const ps of candidates) {
    if (alreadyAlerted.has(ps.id)) {
      continue
    }
    const captured = ps.payment?.captured_at
    if (captured) {
      if (nowMs - new Date(captured).getTime() >= thresholdMs) {
        await raise(ps.id)
      }
      continue
    }
    const check = checkById.get(ps.id)
    if (check?.final) {
      continue
    }
    if (
      check &&
      nowMs - new Date(check.checked_at).getTime() <
        recheckAfterSeconds(Number(check.checks ?? 1)) * 1000
    ) {
      continue
    }
    if (typeof ps.data?.checkout_session_id === "string") {
      toLookUp.push(ps)
    }
  }

  // 2. Stripe lookups: never-checked first (oldest first), then due
  // re-checks (least recently checked first).
  const lastChecked = (ps: any) => {
    const c = checkById.get(ps.id)
    return c ? new Date(c.checked_at).getTime() : -1
  }
  toLookUp.sort((a, b) => {
    const ca = lastChecked(a)
    const cb = lastChecked(b)
    if (ca < 0 !== cb < 0) {
      return ca < 0 ? -1 : 1
    }
    if (ca !== cb) {
      return ca - cb
    }
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  })
  if (!lookup) {
    return alerted
  }
  for (const ps of toLookUp.slice(0, DETECTION_MAX_LOOKUPS)) {
    let outcome: string
    let paidAt: number | null = null
    try {
      const cs = await lookup(ps.data.checkout_session_id)
      outcome = checkoutOutcome(cs, {
        session_id: ps.id,
        amount_cents: ps.data?.amount_cents,
      })
      if (outcome === "captured") {
        paidAt = paidAtMs(cs)
      }
    } catch {
      continue // Stripe unavailable: try again next run
    }
    if (
      outcome === "captured" &&
      paidAt !== null &&
      nowMs - paidAt < thresholdMs
    ) {
      // Paid, but within the threshold: the webhook may still be on its way.
      await store.recordPaymentCheck(
        ps.id,
        "captured_recent",
        false,
        new Date(nowMs)
      )
      continue
    }
    await store.recordPaymentCheck(
      ps.id,
      outcome,
      FINAL_OUTCOMES.has(outcome),
      new Date(nowMs)
    )
    if (outcome === "captured" && (await raise(ps.id))) {
      // Only now final: the dispatch row exists, so alreadyAlerted stops
      // repeats. If raise was busy, the session stays due for a re-check.
      await store.recordPaymentCheck(ps.id, "captured", true, new Date(nowMs))
    }
  }
  return alerted
}
