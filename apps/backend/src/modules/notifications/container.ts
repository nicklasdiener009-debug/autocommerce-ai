import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import { formatLog } from "../../lib/log"
import {
  EXCEPTION_PORT_KEY,
  type ExceptionPort,
} from "../../lib/ops/exception-port"
import { pauseCheck } from "../../lib/ops/pause-guard"
import { STORE_LAUNCH_MODULE } from "../store-launch/setup"
import { MARKETING_OPS_MODULE } from "../marketing-ops"
import { consentHashKey, subjectKey } from "../../lib/marketing-ops/consent"
import { AC_NOTIFICATIONS_MODULE } from "."
import { prepareCustomer, statusLinkFor } from "./customer-container"
import type { StatusLinkFn } from "./customer-container"
import type { DispatchDeps, Prepared } from "./dispatch"
import { attemptDispatch, enqueueAndAttempt } from "./dispatch"
import {
  cartForGoneSession,
  openUnreconciledException,
} from "./unreconciled-exception"
import type { GoneSessionHint } from "./unreconciled-exception"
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

/** Governance action of every message to a customer (catalogue 6.6). */
export const CUSTOMER_MESSAGE_ACTION = "customer_message.send"

type StoreByChannel = {
  findStoreByChannel(id: string): Promise<{ id: string } | null>
}

/**
 * Pause check for a customer message: the store key is the store profile of
 * the order's sales channel (none: only global and category pauses apply).
 * A failed store lookup counts as paused.
 */
export function messagePauseCheck(container: {
  resolve: (key: string) => unknown
}): (s: {
  action: string
  sales_channel_id: string | null
}) => Promise<boolean> {
  const isPaused = pauseCheck(container)
  return async ({ action, sales_channel_id }) => {
    let store_id: string | null = null
    if (sales_channel_id) {
      try {
        const stores = container.resolve(
          STORE_LAUNCH_MODULE
        ) as StoreByChannel & {
          getStore?(id: string): Promise<{ id: string }>
        }
        // A scope id is a sales channel id; a store profile id also counts.
        store_id =
          (await stores.findStoreByChannel(sales_channel_id))?.id ??
          (stores.getStore
            ? (await stores.getStore(sales_channel_id).catch(() => null))?.id
            : null) ??
          null
      } catch {
        return true
      }
    }
    return isPaused({ action, store_id })
  }
}

/**
 * Hard-bounce check for customer mail (B115-01): the store is resolved from
 * the order's sales channel as for pauses; no store, no marketing-ops module
 * or any failure answers false (the mail is sent).
 */
export function hardBounceCheck(container: {
  resolve: (key: string) => unknown
}): (to: string, s: { sales_channel_id: string | null }) => Promise<boolean> {
  return async (to, { sales_channel_id }) => {
    if (!sales_channel_id) return false
    const key = consentHashKey()
    if (!key) return false
    const stores = container.resolve(STORE_LAUNCH_MODULE) as StoreByChannel & {
      getStore?(id: string): Promise<{ id: string }>
    }
    const store_id =
      (await stores.findStoreByChannel(sales_channel_id))?.id ??
      // Same fallback as the pause check: a scope id may already be a store
      // id. B132-08 (IR-W2-102 L4): a Medusa sales channel id (sc_...) is
      // never a store id, so it is not looked up as one.
      (stores.getStore && !sales_channel_id.startsWith("sc_")
        ? (await stores.getStore(sales_channel_id).catch(() => null))?.id
        : null) ??
      null
    if (!store_id) return false
    const ops = container.resolve(MARKETING_OPS_MODULE) as {
      isHardBounced(store: string, subject: string): Promise<boolean>
    }
    return ops.isHardBounced(store_id, subjectKey(store_id, to, key))
  }
}

/**
 * Opens one `governance_denied` exception (reason customer_message_undeliverable)
 * for customer mail skipped because the recipient hard-bounced, so an operator
 * contacts the customer another way (IR-W2-102 M1). Identifiers only. Throws
 * when it cannot open it (dispatch then retries the row).
 */
export function hardBouncedException(container: {
  resolve: (key: string) => unknown
}): (
  row: { id: string; template: string; subject_id: string; created_at?: Date },
  s: { action: string; sales_channel_id: string | null }
) => Promise<void> {
  return async (row, { action, sales_channel_id }) => {
    const port = container.resolve(EXCEPTION_PORT_KEY) as ExceptionPort
    const store = sales_channel_id
      ? await (
          container.resolve(STORE_LAUNCH_MODULE) as StoreByChannel
        ).findStoreByChannel(sales_channel_id)
      : null
    await port.open({
      kind: "governance_denied",
      severity: "medium",
      store_id: store?.id ?? "global",
      order_id: row.template === ORDER_CONFIRMATION ? row.subject_id : null,
      subject_type: "notification_dispatch",
      subject_id: row.id,
      dedupe_key: `notification-hard-bounced:${row.id}`,
      reason_code: "customer_message_undeliverable",
      evidence: { dispatch_id: row.id, template: row.template, action },
      responsible_role: "operations",
      recommended_action: "contact_customer_manually",
      retry_eligible: false,
      approval_required: false,
    })
  }
}

/**
 * Opens one `governance_denied` exception for a customer message that a
 * pause held past PAUSE_MAX_AGE_SECONDS and that is dropped, so an operator
 * can contact the customer by hand. Identifiers only, no personal data.
 * Throws when it cannot open it (the message then keeps waiting).
 */
export function pauseExpiredException(container: {
  resolve: (key: string) => unknown
}): (
  row: { id: string; template: string; subject_id: string; created_at?: Date },
  s: { action: string; sales_channel_id: string | null }
) => Promise<void> {
  return async (row, { action, sales_channel_id }) => {
    const port = container.resolve(EXCEPTION_PORT_KEY) as ExceptionPort
    const store = sales_channel_id
      ? await (
          container.resolve(STORE_LAUNCH_MODULE) as StoreByChannel
        ).findStoreByChannel(sales_channel_id)
      : null
    await port.open({
      kind: "governance_denied",
      severity: "medium",
      store_id: store?.id ?? "global",
      order_id: row.template === ORDER_CONFIRMATION ? row.subject_id : null,
      subject_type: "notification_dispatch",
      subject_id: row.id,
      dedupe_key: `notification-paused-expired:${row.id}`,
      reason_code: "customer_message_paused_expired",
      evidence: {
        dispatch_id: row.id,
        template: row.template,
        action,
        recorded_at: row.created_at?.toISOString() ?? null,
      },
      responsible_role: "operations",
      recommended_action: "contact_customer_manually",
      retry_eligible: false,
      approval_required: false,
    })
  }
}

/**
 * Opens one exception for a mail that ended `failed` (permanent error or all
 * retries used), so the owner sees it and can contact the customer by hand.
 * One per dispatch row (dedupe key). Identifiers and reason code only.
 * Throws when it cannot open it (the dispatcher logs that).
 */
export function mailFailedException(container: {
  resolve: (key: string) => unknown
}): (
  row: { id: string; template: string; subject_id: string },
  reason: string
) => Promise<void> {
  return async (row, reason) => {
    const port = container.resolve(EXCEPTION_PORT_KEY) as ExceptionPort
    await port.open({
      kind: "operating_cycle_failed",
      severity: "medium",
      store_id: "global",
      order_id: row.template === ORDER_CONFIRMATION ? row.subject_id : null,
      subject_type: "notification_dispatch",
      subject_id: row.id,
      dedupe_key: `notification-failed:${row.id}`,
      reason_code: "customer_mail_failed",
      evidence: {
        dispatch_id: row.id,
        template: row.template,
        reason,
      },
      responsible_role: "operations",
      recommended_action: "contact_customer_manually",
      retry_eligible: false,
      approval_required: false,
    })
  }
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
  orderId: string,
  statusLink?: StatusLinkFn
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
      "sales_channel_id",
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
  const statusUrl = await statusLink?.(
    order.id,
    typeof order.sales_channel_id === "string" ? order.sales_channel_id : null,
    payload.locale
  )
  if (statusUrl) payload.status_url = statusUrl
  return {
    kind: "ready",
    to: order.email,
    data: payload as unknown as Record<string, unknown>,
    pause: {
      action: CUSTOMER_MESSAGE_ACTION,
      sales_channel_id:
        typeof order.sales_channel_id === "string"
          ? order.sales_channel_id
          : null,
    },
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

/** True when one of the order's payments came from this payment session. */
async function orderPaidBySession(
  query: Query,
  orderId: string,
  paymentSessionId: string
): Promise<boolean> {
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "payment_collections.payments.payment_session_id"],
    filters: { id: orderId },
  })
  return (data[0]?.payment_collections ?? []).some((pc: any) =>
    (pc?.payments ?? []).some(
      (p: any) => p?.payment_session_id === paymentSessionId
    )
  )
}

export async function prepareOpsUnreconciled(
  query: Query,
  paymentSessionId: string,
  env: NodeJS.ProcessEnv = process.env,
  goneCart?: (paymentSessionId: string) => Promise<string | null>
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
      "deleted_at",
      "payment.id",
      "payment.captured_at",
    ],
    filters: { id: paymentSessionId },
    // B171-01: a paid session that was deleted (replaced) is still alerted.
    withDeleted: true,
  })
  const session = data[0]
  // B171-01: Medusa hard-deletes replaced sessions; a paid one is still
  // alerted, with the cart from the checkout-start binding.
  const goneCartId = session
    ? null
    : ((await goneCart?.(paymentSessionId)) ?? null)
  if (!session && !goneCartId) {
    return { kind: "skip", reason: "session_not_found" }
  }
  let cartId: string | undefined = goneCartId ?? undefined
  if (session) {
    const { data: links } = await query.graph({
      entity: "cart_payment_collection",
      fields: ["cart_id"],
      filters: { payment_collection_id: session.payment_collection_id },
    })
    cartId = links[0]?.cart_id
  }
  if (!cartId) {
    return { kind: "skip", reason: "cart_not_found" }
  }
  const orderId = await orderIdForCart(query, cartId)
  if (orderId) {
    // IR-W2-231 M1: a gone or replaced session whose cart got an order from
    // ANOTHER session is a second charge (double submit), not reconciled.
    const replaced = !session || !!session.deleted_at
    if (
      !replaced ||
      (await orderPaidBySession(query, orderId, paymentSessionId))
    ) {
      // Reconciled in the meantime (e.g. a late webhook completed the cart).
      return { kind: "skip", reason: "reconciled" }
    }
  }
  const capturedAt = session?.payment?.captured_at
  const payload: OpsUnreconciledData = {
    cart_id: cartId,
    payment_session_id: paymentSessionId,
    payment_id: session?.payment?.id ?? null,
    captured_at: capturedAt ? new Date(capturedAt).toISOString() : null,
    amount: session?.amount === undefined ? null : num(session.amount),
    currency_code: session?.currency_code ?? null,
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
      markDeferred: (id, a, r, at) => store.markDeferred(id, a, r, at),
    },
    isPaused: messagePauseCheck(container as never),
    isHardBounced: hardBounceCheck(container as never),
    onHardBounced: hardBouncedException(container as never),
    onPauseExpired: pauseExpiredException(container as never),
    onFailed: mailFailedException(container as never),
    prepare: async (template, subjectId) => {
      switch (template) {
        case ORDER_CONFIRMATION:
          return prepareOrderConfirmation(
            query,
            subjectId,
            statusLinkFor(container, query)
          )
        case OPS_PAYMENT_UNRECONCILED:
          return prepareOpsUnreconciled(query, subjectId, process.env, (id) =>
            cartForGoneSession(container, id)
          )
        default:
          return (
            prepareCustomer(container, isCapturedOrder, template, subjectId) ??
            ({ kind: "skip", reason: "unknown_template" } as Prepared)
          )
      }
    },
    send: async ({ to, template, data, idempotency_key }) => {
      // One Medusa notification record per attempt (idempotency_key carries
      // the attempt number). createNotifications throws when the provider
      // fails; anything but a fresh `success` record counts as not sent.
      let created: { status?: string; external_id?: string | null }
      try {
        created = (await notifications.createNotifications({
          to,
          channel: "email",
          template,
          data,
          idempotency_key,
        })) as unknown as { status?: string; external_id?: string | null }
      } finally {
        // The signed order-status link is a bearer URL: keep it out of the
        // saved notification row (IR-W2-79 L1). Best effort, never throws.
        if (typeof (data as { status_url?: unknown }).status_url === "string")
          await stripStatusUrl(container, idempotency_key)
      }
      if (created?.status !== "success") {
        throw new Error("ac-mail:not_confirmed")
      }
      return { external_id: created.external_id ?? null }
    },
    logger,
  }
}

/** Removes `status_url` from the stored notification row; never throws. */
async function stripStatusUrl(
  container: MedusaContainer,
  idempotencyKey: string
): Promise<void> {
  try {
    const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as {
      raw(sql: string, bindings: unknown[]): Promise<unknown>
    }
    await pg.raw(
      `update "notification" set "data" = "data" - 'status_url' where "idempotency_key" = ?`,
      [idempotencyKey]
    )
  } catch {
    // the row keeps the link; the link expires on its own
  }
}

/**
 * `dispatchDeps` resolves four services; if any is missing (module not
 * loaded, container broken) the entry points must still not throw into the
 * order flow (AG-015-18). Logs a code only, then reports "busy" so the
 * retry job or the detection job picks the work up later.
 */
function safeDispatchDeps(container: MedusaContainer): DispatchDeps | null {
  try {
    return dispatchDeps(container)
  } catch {
    try {
      const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
        error(m: string): void
      }
      logger.error(
        formatLog("notifications", "notification.container_unavailable", {})
      )
    } catch {
      // no logger either: nothing more can be said safely
    }
    return null
  }
}

export {
  AC_PRIVACY_COMPLETED,
  AC_REFUND_SUCCEEDED,
  AC_RETURN_STATE_CHANGED,
  emitCustomerEvent,
  returnTemplateFor,
  scopedSubject,
  sendNewsletterConfirm,
} from "./customer-container"

/** Entry point for the paid-order subscriber. Never throws. */
export async function sendOrderConfirmation(
  container: MedusaContainer,
  orderId: string
) {
  const deps = safeDispatchDeps(container)
  if (!deps) return "busy" as const
  return enqueueAndAttempt(deps, ORDER_CONFIRMATION, orderId)
}

/**
 * Entry point for an unreconciled payment (event subscriber and detection
 * job): the operator alert and an ops exception (payment_uncertain).
 * Deduplicated per Medusa payment session. Never throws.
 */
export async function alertUnreconciled(
  container: MedusaContainer,
  paymentSessionId: string,
  source: string,
  hint?: GoneSessionHint
) {
  if (!SESSION_ID.test(paymentSessionId)) {
    return "skipped" as const
  }
  const deps = safeDispatchDeps(container)
  if (!deps) return "busy" as const
  // AG-015-12b: also an operational exception for the control centre,
  // deduplicated per payment session like the alert. Opened FIRST: for a
  // replaced session its evidence is where the alert finds the cart
  // (IR-W2-231 M1). Never throws.
  await openUnreconciledException(container, paymentSessionId, source, hint)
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

/**
 * Entry point for the customer-mail subscribers (AG-013-12). Never throws.
 * The flow may already have written the dispatch row (so a lost event is
 * still sent by the retry job): attempt it either way. `claim` only takes a
 * due pending or retry row, so a sent or leased row is not sent twice.
 */
export async function sendCustomerMail(
  container: MedusaContainer,
  template: string,
  subjectId: string
) {
  const deps = dispatchDeps(container)
  try {
    const { id } = await deps.store.ensureDispatch(template, subjectId)
    return await attemptDispatch(deps, id)
  } catch {
    return "busy" as const
  }
}
