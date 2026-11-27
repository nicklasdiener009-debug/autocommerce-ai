import { createHash } from "node:crypto"
import { toCents } from "../../../modules/stripe-checkout/money"
import { formatLog } from "../../../modules/stripe-checkout/log"
import type OrderAccessModuleService from "../../../modules/order-access/service"
import type { AttentionReason } from "../../../modules/order-access/service"

/**
 * Validated-cart binding (AG6-03, docs/architecture/checkout-hardening.md
 * section 1). The start route stores the hash with the payment session; the
 * webhook pre-check and the cart completion hook recompute it, so a cart
 * edit after checkout start can never complete an order with data the start
 * route did not validate, even when the total stays the same.
 */

export const BINDING_VERSION = "v1"

/** Cart fields the binding reads (one list for start, webhook and hook). */
export const BINDING_CART_FIELDS = [
  "id",
  "completed_at",
  "region_id",
  "sales_channel_id",
  "currency_code",
  "email",
  "total",
  "tax_total",
  "shipping_total",
  "items.variant_id",
  "items.quantity",
  "items.unit_price",
  "shipping_methods.shipping_option_id",
  "shipping_methods.amount",
  "shipping_address.*",
  "billing_address.*",
]

const ADDRESS_FIELDS = [
  "first_name",
  "last_name",
  "company",
  "address_1",
  "address_2",
  "postal_code",
  "city",
  "province",
  "country_code",
  "phone",
] as const

const str = (v: unknown) =>
  v === null || v === undefined ? "" : typeof v === "string" ? v : String(v)

function cents(v: unknown): string {
  if (v === null || v === undefined) {
    return ""
  }
  return String(toCents(v as never))
}

function address(a: Record<string, unknown> | null | undefined) {
  return ADDRESS_FIELDS.map((k) => str(a?.[k]))
}

const byJson = (a: unknown, b: unknown) => {
  const x = JSON.stringify(a)
  const y = JSON.stringify(b)
  return x < y ? -1 : x > y ? 1 : 0
}

/**
 * Canonical payload: arrays only, fixed order, so the JSON is stable.
 * Exported for tests; never stored or logged (it holds personal data).
 */
export function bindingPayload(cart: any): unknown[] {
  const items = (cart?.items ?? [])
    .map((i: any) => [
      str(i?.variant_id),
      str(i?.quantity),
      cents(i?.unit_price),
    ])
    .sort(byJson)
  const shipping = (cart?.shipping_methods ?? [])
    .map((m: any) => [str(m?.shipping_option_id), cents(m?.amount)])
    .sort(byJson)
  return [
    BINDING_VERSION,
    str(cart?.id),
    str(cart?.region_id),
    str(cart?.sales_channel_id),
    str(cart?.currency_code),
    items,
    str(cart?.email),
    address(cart?.shipping_address),
    address(cart?.billing_address),
    shipping,
    [cents(cart?.total), cents(cart?.tax_total), cents(cart?.shipping_total)],
  ]
}

export function bindingHash(cart: any): string {
  return createHash("sha256")
    .update(JSON.stringify(bindingPayload(cart)), "utf8")
    .digest("hex")
}

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

export async function loadBindingCart(query: Query, cartId: string) {
  const { data } = await query.graph({
    entity: "cart",
    fields: BINDING_CART_FIELDS,
    filters: { id: cartId },
  })
  return data[0] ?? null
}

export type BindingCheck =
  | { ok: true }
  | {
      ok: false
      reason: "no_record" | "unbound" | "other_session" | "changed"
    }

/**
 * Pure comparison. An unbound record (no binding stored, e.g. a session
 * started before this change) fails closed.
 */
export function compareBinding(
  record:
    | { binding_hash?: string | null; bound_session_id?: string | null }
    | null
    | undefined,
  sessionId: string | undefined,
  currentHash: string
): BindingCheck {
  if (!record) {
    return { ok: false, reason: "no_record" }
  }
  if (!record.binding_hash || !record.bound_session_id) {
    return { ok: false, reason: "unbound" }
  }
  if (!sessionId || record.bound_session_id !== sessionId) {
    return { ok: false, reason: "other_session" }
  }
  return record.binding_hash === currentHash
    ? { ok: true }
    : { ok: false, reason: "changed" }
}

/** Loads the cart and the record and compares (webhook and hook paths). */
export async function verifyBinding(
  query: Query,
  orderAccess: OrderAccessModuleService,
  cartId: string,
  sessionId: string | undefined
): Promise<BindingCheck> {
  const [cart, record] = await Promise.all([
    loadBindingCart(query, cartId),
    orderAccess.findByCart(cartId),
  ])
  if (!cart) {
    return { ok: false, reason: "no_record" }
  }
  return compareBinding(record, sessionId, bindingHash(cart))
}

export const UNRECONCILED_EVENT = "ac.payment.unreconciled"

type Logger = { warn(m: string): void; error(m: string): void }
type EventBus = {
  emit(
    data: { name: string; data: Record<string, unknown> },
    options?: Record<string, unknown>
  ): Promise<void>
}

/**
 * Marks the cart as needing a person (once) and, only for the call that set
 * the marker, emits `ac.payment.unreconciled` with ids only (section 1.6;
 * the email subscriber belongs to AG-003-03). Never throws: a failed emit is
 * logged, the payment state stays as it is.
 */
export async function flagAttention(args: {
  orderAccess: OrderAccessModuleService
  eventBus?: EventBus | null
  logger: Logger
  cartId: string
  paymentSessionId?: string
  reason: AttentionReason
}): Promise<boolean> {
  const { orderAccess, eventBus, logger, cartId, paymentSessionId, reason } =
    args
  let changed = false
  try {
    changed = await orderAccess.markAttention(cartId, reason)
  } catch {
    logger.error(
      formatLog("checkout", "attention.mark_failed", {
        cart_id: cartId,
        reason,
      })
    )
    return false
  }
  if (changed && eventBus) {
    try {
      await eventBus.emit({
        name: UNRECONCILED_EVENT,
        data: { cart_id: cartId, payment_session_id: paymentSessionId ?? null },
      })
    } catch {
      logger.error(
        formatLog("checkout", "attention.emit_failed", {
          cart_id: cartId,
          reason,
        })
      )
    }
  }
  return changed
}
