import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { formatLog } from "../../lib/log"
import { createHash } from "node:crypto"
import { pauseCheck } from "../../lib/ops/pause-guard"
import { orderStatusUrl, signOrderLink } from "../../lib/order-link"
import { ORDER_ACCESS_MODULE } from "../order-access"
import { AC_NOTIFICATIONS_MODULE } from "."
import { POST_PURCHASE_MODULE } from "../post-purchase"
import { PRIVACY_REQUEST_MODULE } from "../privacy-request"
import { STORE_LAUNCH_MODULE } from "../store-launch/setup"
import type { DispatchDeps, Prepared } from "./dispatch"
import { enqueueAndAttempt } from "./dispatch"
import { emailLocale, type EmailLocale } from "./templates"
import {
  NEWSLETTER_CONFIRM,
  ORDER_CANCELLED,
  ORDER_SHIPPED,
  PRIVACY_COMPLETED,
  REFUND_ISSUED,
  RETURN_APPROVED,
  RETURN_RECEIVED,
  RETURN_REJECTED,
  WITHDRAWAL_RECEIVED,
  type CustomerEmailData,
} from "./templates/customer"
import { orderLegalSeller } from "./templates/order-legal"

/**
 * AG-013-12: send paths for the customer e-mails of AG-013-11. Every message
 * is a dispatch row keyed (template, subject id), so a replayed event sends
 * once; recipient and content are read from stored records at send time (the
 * event carries identifiers only) and every message is checked against the
 * governance pause by dispatch.ts (action customer_message.send).
 */

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}
type Resolver = { resolve: (key: string) => unknown }

/** Governance action of every message to a customer (catalogue 6.6). */
const ACTION = "customer_message.send"

const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/
const ID = /^[A-Za-z0-9_-]{1,128}$/
const SUBJECT_KEY = /^msub_[0-9a-f]{64}$/

/** Event names this module listens to (emitted by the post-purchase, privacy and marketing flows). */
export const AC_REFUND_SUCCEEDED = "ac.refund.succeeded"
export const AC_RETURN_STATE_CHANGED = "ac.return.state_changed"
export const AC_PRIVACY_COMPLETED = "ac.privacy.completed"

const RETURN_TEMPLATE: Record<string, string> = {
  authorised: RETURN_APPROVED,
  rejected: RETURN_REJECTED,
  received: RETURN_RECEIVED,
}

/** `store:entity` subject ids for records that are read per store. */
export function scopedSubject(storeId: string, id: string): string {
  return `${storeId}:${id}`
}
function splitSubject(s: string): [string, string] | null {
  const i = s.indexOf(":")
  if (i < 1) return null
  const a = s.slice(0, i)
  const b = s.slice(i + 1)
  return ID.test(a) && ID.test(b) ? [a, b] : null
}

function num(v: unknown): number {
  const n =
    typeof v === "object" && v !== null && "numeric" in v
      ? (v as any).numeric
      : Number(v)
  return Number.isFinite(n) ? n : 0
}

function minorDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat("en", {
        style: "currency",
        currency: currency.toUpperCase(),
      }).resolvedOptions().maximumFractionDigits ?? 2
    )
  } catch {
    return 2
  }
}

/** https only; anything else is dropped so a mail never carries it. */
export function httpsBase(v: unknown): string | null {
  if (typeof v !== "string") return null
  try {
    const u = new URL(v)
    if (u.protocol !== "https:" || u.username || u.password) return null
    return u.origin
  } catch {
    return null
  }
}

type StoreView = {
  id: string
  storefront_url?: string | null
}

async function storeOf(
  c: Resolver,
  id: string | null
): Promise<StoreView | null> {
  if (!id) return null
  try {
    const svc = c.resolve(STORE_LAUNCH_MODULE) as {
      findStoreByChannel(id: string): Promise<StoreView | null>
      getStore?(id: string): Promise<StoreView>
    }
    // Admin scopes carry a sales channel id; a store profile id also works.
    const byChannel = await svc.findStoreByChannel(id)
    if (byChannel) return byChannel
    return svc.getStore ? await svc.getStore(id).catch(() => null) : null
  } catch {
    return null
  }
}

export type StatusLinkFn = (
  orderId: string,
  salesChannelId: string | null,
  locale: string
) => Promise<string | null>

/**
 * Signed order-status link for a mail (AG-016-05): the storefront origin of
 * the order's store (https only), the order's reference and a signed token.
 * Null when anything is missing (no secret, no https storefront URL, no
 * reference): the mail is then sent without the link. Never throws, never
 * logs the link.
 */
export function statusLinkFor(c: Resolver, query: Query): StatusLinkFn {
  return async (orderId, salesChannelId, locale) => {
    try {
      const origin = httpsBase(
        (await storeOf(c, salesChannelId))?.storefront_url
      )
      if (!origin) return null
      const { data } = await query.graph({
        entity: "order_cart",
        fields: ["cart_id"],
        filters: { order_id: orderId },
      })
      const cartId = data[0]?.cart_id
      if (typeof cartId !== "string") return null
      const access = c.resolve(ORDER_ACCESS_MODULE) as {
        findByCart(id: string): Promise<{ order_ref: string } | null>
      }
      const ref = (await access.findByCart(cartId))?.order_ref
      if (!ref) return null
      const token = signOrderLink(ref, Date.now() / 1000)
      return token ? orderStatusUrl(origin, locale, ref, token) : null
    } catch {
      return null
    }
  }
}

/** The store profile has no display name yet: the template falls back to its placeholder. */
const storeName = (): string | null => null

const pause = (sales_channel_id: string | null) => ({
  action: ACTION,
  sales_channel_id,
})

const ORDER_FIELDS = [
  "id",
  "display_id",
  "email",
  "locale",
  "currency_code",
  "sales_channel_id",
  "shipping_address.country_code",
  "payment_collections.status",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.provider_id",
]

async function loadOrder(
  query: Query,
  orderId: string,
  extra: string[] = []
): Promise<any | null> {
  const { data } = await query.graph({
    entity: "order",
    fields: [...ORDER_FIELDS, ...extra],
    filters: { id: orderId },
  })
  return data[0] ?? null
}

function base(order: any): CustomerEmailData {
  return {
    locale: emailLocale(order.locale, order.shipping_address?.country_code),
    store_name: storeName(),
    display_id: order.display_id,
    currency_code: String(order.currency_code ?? "eur"),
  }
}

function ready(
  to: unknown,
  data: CustomerEmailData,
  p: ReturnType<typeof pause>
): Prepared {
  if (typeof to !== "string" || !EMAIL.test(to)) {
    return { kind: "skip", reason: "invalid_recipient" }
  }
  return {
    kind: "ready",
    to,
    data: data as unknown as Record<string, unknown>,
    pause: p,
  }
}

/** Shipment created: subject id = Medusa fulfillment id. */
export async function prepareOrderShipped(
  query: Query,
  isCaptured: (o: any) => boolean,
  fulfillmentId: string,
  statusLink?: StatusLinkFn
): Promise<Prepared> {
  const { data: links } = await query.graph({
    entity: "order_fulfillment",
    fields: ["order_id"],
    filters: { fulfillment_id: fulfillmentId },
  })
  const orderId = links[0]?.order_id
  if (!orderId) return { kind: "not_ready", reason: "order_link_missing" }
  const order = await loadOrder(query, orderId, [
    "fulfillments.id",
    "fulfillments.shipped_at",
    "fulfillments.labels.tracking_number",
    "fulfillments.labels.tracking_url",
  ])
  if (!order) return { kind: "skip", reason: "order_not_found" }
  if (!isCaptured(order)) return { kind: "skip", reason: "not_paid" }
  const f = (order.fulfillments ?? []).find((x: any) => x?.id === fulfillmentId)
  if (!f) return { kind: "not_ready", reason: "fulfillment_missing" }
  const label = (f.labels ?? [])[0]
  const data = {
    ...base(order),
    carrier: null,
    tracking_url: httpsBase(label?.tracking_url)
      ? String(label.tracking_url)
      : null,
    status_url:
      (await statusLink?.(
        order.id,
        order.sales_channel_id ?? null,
        base(order).locale
      )) ?? null,
  }
  return ready(order.email, data, pause(order.sales_channel_id ?? null))
}

/** Order cancelled: subject id = order id. */
export async function prepareOrderCancelled(
  query: Query,
  isCaptured: (o: any) => boolean,
  orderId: string
): Promise<Prepared> {
  const order = await loadOrder(query, orderId)
  if (!order) return { kind: "skip", reason: "order_not_found" }
  // An order that was never paid through the verified path never got a
  // confirmation, so it gets no cancellation either.
  if (!isCaptured(order)) return { kind: "skip", reason: "not_paid" }
  return ready(order.email, base(order), pause(order.sales_channel_id ?? null))
}

/** Refund succeeded: subject id = `store:refund_request_id`. */
export async function prepareRefundIssued(
  query: Query,
  c: Resolver,
  subject: string
): Promise<Prepared> {
  const ids = splitSubject(subject)
  if (!ids) return { kind: "skip", reason: "bad_subject" }
  let refund: any
  try {
    const svc = c.resolve(POST_PURCHASE_MODULE) as any
    refund = await svc.getRefund(ids[1], ids[0])
  } catch {
    return { kind: "skip", reason: "refund_not_found" }
  }
  if (refund.status !== "succeeded") {
    return { kind: "not_ready", reason: "refund_not_final" }
  }
  const order = await loadOrder(query, refund.order_id)
  if (!order) return { kind: "skip", reason: "order_not_found" }
  const currency = String(refund.currency ?? order.currency_code ?? "eur")
  const data = {
    ...base(order),
    currency_code: currency,
    amount: num(refund.amount_minor) / 10 ** minorDigits(currency),
  }
  return ready(order.email, data, pause(order.sales_channel_id ?? null))
}

/**
 * Return approved, rejected or received: subject id = `store:return_id`; the
 * template says which. The message is sent only while the return still is in
 * the state the template announces (or past it for approved).
 */
export async function prepareReturnNotice(
  query: Query,
  c: Resolver,
  template: string,
  subject: string
): Promise<Prepared> {
  const ids = splitSubject(subject)
  if (!ids) return { kind: "skip", reason: "bad_subject" }
  let ret: any
  try {
    const svc = c.resolve(POST_PURCHASE_MODULE) as any
    ret = await svc.getReturn(ids[1], ids[0])
  } catch {
    return { kind: "skip", reason: "return_not_found" }
  }
  const allowed: Record<string, string[]> = {
    [RETURN_APPROVED]: ["authorised", "in_transit", "received", "closed"],
    [RETURN_REJECTED]: ["rejected"],
    [RETURN_RECEIVED]: ["received", "closed"],
  }
  if (!(allowed[template] ?? []).includes(ret.status)) {
    return { kind: "skip", reason: "state_changed" }
  }
  const order = await loadOrder(query, ret.order_id)
  if (!order) return { kind: "skip", reason: "order_not_found" }
  return ready(order.email, base(order), pause(order.sales_channel_id ?? null))
}

/** Privacy request completed: subject id = `store:request_id`. */
export async function preparePrivacyCompleted(
  c: Resolver,
  subject: string
): Promise<Prepared> {
  const ids = splitSubject(subject)
  if (!ids) return { kind: "skip", reason: "bad_subject" }
  let req: any
  try {
    const svc = c.resolve(PRIVACY_REQUEST_MODULE) as any
    req = await svc.getRequest(ids[0], ids[1])
  } catch {
    return { kind: "skip", reason: "request_not_found" }
  }
  if (req.status !== "completed") {
    return { kind: "not_ready", reason: "not_completed" }
  }
  // After erasure the address is gone: nothing to send to.
  const to = req.contact?.email
  if (!to) return { kind: "skip", reason: "no_recipient" }
  const locale: EmailLocale = req.language === "de" ? "de-DE" : "nl-NL"
  const data: CustomerEmailData = {
    locale,
    store_name: storeName(),
    reference: String(req.id),
  }
  return ready(to, data, pause(req.store_id))
}

/** Dispatcher `prepare` for the customer templates; null when not one of ours. */
export function prepareCustomer(
  container: MedusaContainer,
  isCaptured: (o: any) => boolean,
  template: string,
  subjectId: string
): Promise<Prepared> | null {
  const query = container.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  switch (template) {
    case ORDER_SHIPPED:
      return prepareOrderShipped(
        query,
        isCaptured,
        subjectId,
        statusLinkFor(container, query)
      )
    case ORDER_CANCELLED:
      return prepareOrderCancelled(query, isCaptured, subjectId)
    case REFUND_ISSUED:
      return prepareRefundIssued(query, container, subjectId)
    case RETURN_APPROVED:
    case RETURN_REJECTED:
    case RETURN_RECEIVED:
      return prepareReturnNotice(query, container, template, subjectId)
    case PRIVACY_COMPLETED:
      return preparePrivacyCompleted(container, subjectId)
    default:
      return null
  }
}

/** Template for a return status, or null when that state sends nothing. */
export function returnTemplateFor(status: unknown): string | null {
  return typeof status === "string" ? (RETURN_TEMPLATE[status] ?? null) : null
}

/** Entry point for a subscriber. Never throws. */
export async function sendCustomerEmail(
  deps: DispatchDeps,
  template: string,
  subjectId: string
) {
  return enqueueAndAttempt(deps, template, subjectId)
}

/**
 * Event emit for the AG flows (refund, return, privacy). The event holds
 * identifiers only. The dispatch row is written first (pending, due at once),
 * so a lost or failed emit is still sent by the retry job (IR-W2-61 B4). A
 * missing bus or a failed emit is logged and never reaches the caller: the
 * flow's own state is already written.
 */
export async function emitCustomerEvent(
  c: Resolver,
  name: string,
  data: Record<string, string>,
  dispatch?: { template: string; subject: string }
): Promise<void> {
  const warn = (event: string) => {
    try {
      const logger = c.resolve(ContainerRegistrationKeys.LOGGER) as {
        warn(m: string): void
      }
      logger.warn(formatLog("notifications", event, { name }))
    } catch {
      // no logger
    }
  }
  if (dispatch) {
    try {
      const store = c.resolve(AC_NOTIFICATIONS_MODULE) as {
        ensureDispatch(t: string, s: string): Promise<unknown>
      }
      await store.ensureDispatch(dispatch.template, dispatch.subject)
    } catch {
      warn("event.dispatch_row_failed")
    }
  }
  try {
    const bus = c.resolve(Modules.EVENT_BUS) as {
      emit(m: { name: string; data: unknown }): Promise<unknown>
    }
    await bus.emit({ name, data })
  } catch {
    warn("event.emit_failed")
  }
}

export type NewsletterConfirmInput = {
  store_id: string
  subject_key: string
  token: string
  address: string
  locale?: EmailLocale
}

/**
 * Newsletter double opt-in (AG-013-04 confirm page). The address and token
 * exist only in this call and in the mail: the marketing module keeps only the
 * token hash (single use, DOUBLE_OPT_IN_TTL_MS = 48 h). One send per written
 * signup request. The store is resolved from the scope id (sales channel or
 * store profile); with no store, or no https storefront URL on it, nothing is
 * sent. The link is built from that store's URL only. A pause for that store
 * drops the send (the person can sign up again). Medusa's notification row is
 * redacted right after the provider call (`to`, `data`, provider data), so the
 * address and the link token are not kept; the idempotency key carries a hash
 * of the token, not the token. Never throws.
 */
export async function sendNewsletterConfirm(
  container: MedusaContainer,
  input: NewsletterConfirmInput
): Promise<"sent" | "paused" | "skipped" | "failed"> {
  // Never throws: a container without a logger only loses the log line.
  let logger: { warn(m: string): void } | undefined
  try {
    logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
      warn(m: string): void
    }
  } catch {
    logger = undefined
  }
  const fail = (event: string) => {
    logger?.warn(
      formatLog("notifications", event, { subject_key: input.subject_key })
    )
  }
  if (
    !ID.test(input.store_id) ||
    !SUBJECT_KEY.test(input.subject_key) ||
    input.token.length < 16 ||
    input.token.length > 200 ||
    !EMAIL.test(input.address)
  ) {
    return "skipped"
  }
  const store = await storeOf(container, input.store_id)
  if (!store) {
    fail("newsletter.store_unknown")
    return "skipped"
  }
  const origin = httpsBase(store.storefront_url)
  if (!origin) {
    fail("newsletter.no_https_storefront")
    return "skipped"
  }
  const locale = input.locale ?? "nl-NL"
  const url = new URL(`/${locale.slice(0, 2)}/newsletter/confirm`, origin)
  url.searchParams.set("store", input.store_id)
  url.searchParams.set("subject", input.subject_key)
  url.searchParams.set("token", input.token)
  const key = `${NEWSLETTER_CONFIRM}:${input.subject_key}:${createHash("sha256")
    .update(input.token)
    .digest("hex")
    .slice(0, 16)}`
  try {
    const paused = await pauseCheck(container)({
      action: ACTION,
      store_id: store.id,
    })
    if (paused) {
      fail("newsletter.paused")
      return "paused"
    }
    const data: CustomerEmailData = {
      locale,
      store_name: storeName(),
      confirm_url: url.toString(),
    }
    const notifications = container.resolve(Modules.NOTIFICATION) as any
    try {
      const created = await notifications.createNotifications({
        to: input.address,
        channel: "email",
        template: NEWSLETTER_CONFIRM,
        data,
        idempotency_key: key,
      })
      if (created?.status !== "success") {
        fail("newsletter.not_confirmed")
        return "failed"
      }
      return "sent"
    } finally {
      await redactNotification(container, key, fail)
    }
  } catch {
    fail("newsletter.send_failed")
    return "failed"
  }
}

/** Removes the address and the link token from the stored notification row. */
async function redactNotification(
  container: Resolver,
  idempotencyKey: string,
  fail: (e: string) => void
): Promise<void> {
  try {
    const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as {
      raw(sql: string, bindings: unknown[]): Promise<unknown>
    }
    await pg.raw(
      `update "notification" set "to" = 'redacted', "data" = '{}'::jsonb, "provider_data" = null where "idempotency_key" = ?`,
      [idempotencyKey]
    )
  } catch {
    fail("newsletter.redact_failed")
  }
}

export type WithdrawalAckInput = {
  store_id: string
  order_id: string
  display_id: number
  address: string
  locale: EmailLocale
  name: string
  received_at: string
  items: string[]
}

/**
 * B162-04a: acknowledgement of an online withdrawal on a durable medium,
 * without undue delay, with its content and the time of receipt
 * (§ 356a(4) BGB; Art. 11a(3) Directive 2011/83/EU as amended by
 * Directive (EU) 2023/2673). One per order and receipt time. Never throws.
 * The stored notification row is kept: it is the shop's record of the
 * statement (not redacted, unlike the newsletter token).
 */
export async function sendWithdrawalAck(
  container: MedusaContainer,
  input: WithdrawalAckInput
): Promise<"sent" | "paused" | "skipped" | "failed"> {
  let logger: { warn(m: string): void } | undefined
  try {
    logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
      warn(m: string): void
    }
  } catch {
    logger = undefined
  }
  const fail = (event: string) => {
    logger?.warn(
      formatLog("notifications", event, { order_id: input.order_id })
    )
  }
  if (
    !ID.test(input.store_id) ||
    !ID.test(input.order_id) ||
    !EMAIL.test(input.address)
  ) {
    return "skipped"
  }
  const key = `${WITHDRAWAL_RECEIVED}:${input.order_id}:${createHash("sha256")
    .update(input.received_at)
    .digest("hex")
    .slice(0, 16)}`
  try {
    const paused = await pauseCheck(container)({
      action: ACTION,
      store_id: input.store_id,
    })
    if (paused) {
      // The statement itself stands; ops must send the ack by hand.
      fail("withdrawal.ack_paused")
      return "paused"
    }
    const data: CustomerEmailData = {
      locale: input.locale,
      store_name: storeName(),
      display_id: input.display_id,
      withdrawal: {
        name: input.name,
        received_at: input.received_at,
        items: input.items,
        return_address: orderLegalSeller().returnAddress,
      },
    }
    const notifications = container.resolve(Modules.NOTIFICATION) as any
    const created = await notifications.createNotifications({
      to: input.address,
      channel: "email",
      template: WITHDRAWAL_RECEIVED,
      data,
      idempotency_key: key,
    })
    if (created?.status !== "success") {
      fail("withdrawal.ack_not_confirmed")
      return "failed"
    }
    return "sent"
  } catch {
    fail("withdrawal.ack_failed")
    return "failed"
  }
}
