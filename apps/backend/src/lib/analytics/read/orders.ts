import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../checkout/constants"
import { MARKETS } from "../../validation/types"
import type { ShippingMethodInput } from "../rules/shipping-revenue"
import type { Market, OrderLineInput } from "../types"
import { MAX_ORDER_LINES, periodTooLarge } from "./errors"
import type { MeasurementSource, RawOrder, RawRegion } from "./ports"
import { periodRange } from "./time"

/**
 * Captured order lines of one store, market and period (contract 8.1, as
 * amended by commerce-operations.md 4.7.1). Paid = a completed payment
 * collection with a captured payment of a counted provider
 * (`COUNTED_PAYMENT_PROVIDERS`); the order date is the earliest such
 * capture. An order with a captured payment of any other provider is never
 * counted, and never silently skipped: the report lists it per provider. Records are read when a report runs, so a repeated webhook cannot
 * count an order twice. Nothing about the customer is read.
 */

/**
 * An order is created when the webhook completes the cart, right before or
 * at capture. Orders created up to this long before the period are read so a
 * late capture still lands in the right period. A Stripe Checkout Session
 * lives at most 31 minutes, so 7 days is a wide margin (accepted by the
 * PROMPT-008 lead).
 */
export const CAPTURE_LAG_MS = 7 * 24 * 60 * 60 * 1000

/** Per order: what the payment fee is computed from. */
export type OrderFacts = {
  order_id: string
  captured_at: string
  /** What the customer paid (captured Stripe amount), shipping included; null when unreadable. */
  order_total: string | null
  customer_paid_shipping: boolean
  /**
   * order-contribution-v2: the order's shipping methods (total with VAT and
   * charged rate); null when any is unreadable or their totals do not add
   * up to the order's shipping total.
   */
  shipping_methods: ShippingMethodInput[] | null
}

export type OrderRead = {
  lines: OrderLineInput[]
  orders: Map<string, OrderFacts>
  /** Captured lines without a product or variant; never in any product. */
  skipped_lines: number
  /** Counted orders per counted provider id. */
  providers: Map<string, number>
  /** Captured money of counted orders per counted provider; null when any amount is unreadable. */
  provider_captured: Map<string, bigint | null>
  /** Orders of the scope with a captured payment whose capture time cannot be read (not counted). */
  unreadable_capture_orders: number
  /** Orders not counted because a captured payment is of an unknown provider, per provider id. */
  unknown_providers: Map<string, number>
}

/**
 * Payment providers whose captured payments the report counts, with the
 * label the report shows (4.7.1). Our Stripe Checkout provider (TEST mode
 * only, D-020) and Medusa's built-in system provider, which records payments
 * an admin marks as paid (manual payments, and the provider the HTTP specs
 * use). Any other provider is unknown: its orders are flagged, not counted.
 */
export const COUNTED_PAYMENT_PROVIDERS: Readonly<Record<string, string>> =
  Object.freeze({
    [STRIPE_CHECKOUT_PROVIDER_ID]: "stripe_checkout",
    pp_system_default: "medusa_system",
  })

const isCounted = (provider_id: unknown) =>
  typeof provider_id === "string" &&
  Object.prototype.hasOwnProperty.call(COUNTED_PAYMENT_PROVIDERS, provider_id)

/** A provider id as the report may show it (bounded, plain characters). */
function providerKey(provider_id: unknown): string {
  const s = typeof provider_id === "string" ? provider_id : ""
  // Never a value a stored report would refuse as an order, cart or customer ID.
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(s) &&
    !/(?:^|[^A-Za-z0-9])(?:order|ord|cart|cus|ordli)_?[0-9]/i.test(s)
    ? s
    : "unreadable"
}

const empty = (): OrderRead => ({
  lines: [],
  orders: new Map(),
  skipped_lines: 0,
  providers: new Map(),
  provider_captured: new Map(),
  unreadable_capture_orders: 0,
  unknown_providers: new Map(),
})

/** Marker for a value Medusa returned that is not a usable amount. */
export const INVALID = "invalid"

/**
 * A Medusa EUR amount (major units: number, decimal string or BigNumber) to
 * integer cents as a decimal string; null when it is not a non-negative
 * amount in whole cents. Nothing is rounded: "19.995" is null, so the order
 * is `invalid_line` (a number is first cut to 6 decimals, which only drops
 * binary float noise such as 25.900000000000002).
 */
export function minorOf(v: unknown): string | null {
  const text = decimalText(v)
  const m = text === null ? null : DECIMAL.exec(text)
  if (!m) return null
  const frac = m[2] ?? ""
  if (/[^0]/.test(frac.slice(2))) return null
  const cents = BigInt(m[1]) * 100n + BigInt(frac.slice(0, 2).padEnd(2, "0"))
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? String(cents) : null
}

const DECIMAL = /^(\d+)(?:\.(\d+))?$/

/** A Medusa amount as plain decimal text, or null. */
function decimalText(v: unknown): string | null {
  if (typeof v === "number")
    return Number.isFinite(v) && Math.abs(v) < 1e15 ? v.toFixed(6) : null
  if (typeof v === "string") return v.trim()
  if (v !== null && typeof v === "object") {
    const o = v as { numeric?: unknown; value?: unknown }
    if (typeof o.value === "string" || typeof o.value === "number")
      return decimalText(o.value)
    if (typeof o.numeric === "number") return decimalText(o.numeric)
  }
  return null
}

function numberOf(v: unknown): number | null {
  const text = decimalText(v)
  if (text === null || text === "") return null
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}

/** Tax rates (percent) of a line in basis points; null without a tax line. */
export function vatBpOf(
  tax_lines: { rate?: unknown }[] | null | undefined
): string | null {
  if (!tax_lines || tax_lines.length === 0) return null
  let bp = 0
  for (const t of tax_lines) {
    const rate = numberOf(t?.rate)
    if (rate === null || rate < 0) return INVALID
    bp += Math.round(rate * 100)
  }
  return String(bp)
}

/**
 * A line's or shipping method's VAT rate in basis points, or null when its
 * tax data is inconsistent (4.7.1). With no tax line it is untaxed (0 %)
 * only when its tax lines were read (an array) and its tax total reads as
 * exactly 0. An explicit 0 % tax line is 0 % too, refused only when a tax
 * total is given and is not 0. Pure.
 */
export function chargedVatBp(i: {
  tax_total?: unknown
  tax_lines?: { rate?: unknown }[] | null
}): string | null {
  if (!Array.isArray(i.tax_lines)) return null
  const bp = vatBpOf(i.tax_lines)
  if (bp === INVALID) return null
  if (bp === null) return minorOf(i.tax_total) === "0" ? "0" : null
  if (bp === "0" && i.tax_total !== undefined && i.tax_total !== null)
    return minorOf(i.tax_total) === "0" ? "0" : null
  return bp
}

/**
 * An order's shipping methods for the shipping refund and income, or null
 * when they cannot be read: not an array, a method without an id or a
 * readable total, or inconsistent tax data (`chargedVatBp`). With
 * `shipping_total` given, the totals must add up to it. Pure.
 */
export function shippingMethodsOf(order: {
  shipping_total?: unknown
  shipping_methods?: RawOrder["shipping_methods"]
}): ShippingMethodInput[] | null {
  if (!Array.isArray(order.shipping_methods)) return null
  const out: ShippingMethodInput[] = []
  let sum = 0n
  for (const m of order.shipping_methods) {
    const total = minorOf(m?.total)
    const vat_bp = m ? chargedVatBp(m) : null
    if (!m?.id || total === null || vat_bp === null) return null
    sum += BigInt(total)
    out.push({ method_id: m.id, total, vat_bp })
  }
  if (order.shipping_total !== undefined) {
    const st = minorOf(order.shipping_total)
    if (st === null || BigInt(st) !== sum) return null
  }
  return out.sort((a, b) =>
    a.method_id < b.method_id ? -1 : a.method_id > b.method_id ? 1 : 0
  )
}

/**
 * EUR regions that serve exactly one market: the market's country and no
 * other market's country. A region that serves both cannot be split without
 * reading the customer's address, so its orders are never counted.
 */
export function marketRegionIds(
  regions: RawRegion[],
  market: Market
): string[] {
  const others = MARKETS.filter((m) => m !== market)
  return regions
    .filter(
      (r) =>
        String(r.currency_code).toLowerCase() === "eur" &&
        r.countries.map((c) => String(c).toLowerCase()).includes(market) &&
        !others.some((m) =>
          r.countries.map((c) => String(c).toLowerCase()).includes(m)
        )
    )
    .map((r) => r.id)
}

/** Payments of completed payment collections marked captured, any provider, readable time or not. */
function captures(order: RawOrder) {
  return (order.payment_collections ?? [])
    .filter((pc) => pc?.status === "completed")
    .flatMap((pc) => pc.payments ?? [])
    .filter((p) => !!p?.captured_at)
}
const timeOf = (p: { captured_at?: string | Date | null }) =>
  new Date(p.captured_at as string | Date).getTime()

const bump = (m: Map<string, number>, k: string) =>
  m.set(k, (m.get(k) ?? 0) + 1)

/**
 * Pure: the lines of captured orders of one store and market regions with a
 * capture time in `[start, end)`. A cancelled order with a captured payment
 * still counts: the money was captured and our provider refuses every refund
 * (spike 1.2), so a refund only shows through a `refund_minor` entry.
 *
 * @throws MeasurementReadError `period_too_large` above `MAX_ORDER_LINES`.
 */
export function orderLinesFrom(
  orders: RawOrder[],
  scope: {
    store_id: string
    market: Market
    region_ids: string[]
    start: Date
    end: Date
  }
): OrderRead {
  const out = empty()
  const seen = new Set<string>()
  for (const order of orders) {
    if (!order || seen.has(order.id)) continue
    seen.add(order.id)
    if (
      order.sales_channel_id !== scope.store_id ||
      !scope.region_ids.includes(order.region_id ?? "") ||
      String(order.currency_code ?? "").toLowerCase() !== "eur"
    )
      continue
    const all = captures(order)
    if (all.length === 0) continue
    const times = all.map(timeOf).filter((t) => !Number.isNaN(t))
    const captured_ms = times.length ? Math.min(...times) : null
    // An order whose capture time is unreadable may belong to this period:
    // it is flagged, never silently left out.
    const maybeHere =
      captured_ms === null ||
      (captured_ms >= scope.start.getTime() &&
        captured_ms < scope.end.getTime())
    if (!maybeHere) continue
    // Provider first: an unknown provider is flagged whatever its time.
    const unknown = all.filter((p) => !isCounted(p.provider_id))
    if (unknown.length > 0) {
      // Refused, not skipped: a part of the order's money cannot be read.
      for (const k of new Set(unknown.map((p) => providerKey(p.provider_id))))
        bump(out.unknown_providers, k)
      continue
    }
    if (captured_ms === null || times.length < all.length) {
      out.unreadable_capture_orders += 1
      continue
    }
    const paid = all
    for (const k of new Set(paid.map((p) => String(p.provider_id))))
      bump(out.providers, k)
    const captured_at = new Date(captured_ms).toISOString()

    let total: bigint | null = 0n
    for (const p of paid) {
      const m = minorOf(p.amount)
      total = m === null || total === null ? null : total + BigInt(m)
      const k = String(p.provider_id)
      const before = out.provider_captured.has(k)
        ? (out.provider_captured.get(k) as bigint | null)
        : 0n
      out.provider_captured.set(
        k,
        m === null || before === null ? null : before + BigInt(m)
      )
    }
    const shipping = minorOf(order.shipping_total)
    out.orders.set(order.id, {
      order_id: order.id,
      captured_at,
      order_total: total === null ? null : String(total),
      // An unreadable shipping total is treated as paid: the line is incomplete.
      customer_paid_shipping: shipping === null || shipping !== "0",
      shipping_methods: shippingMethodsOf(order),
    })

    for (const item of order.items ?? []) {
      if (!item?.product_id || !item?.variant_id) {
        out.skipped_lines += 1
        continue
      }
      const quantity = numberOf(item.quantity)
      out.lines.push({
        order_id: order.id,
        line_id: item.id,
        product_id: item.product_id,
        variant_id: item.variant_id,
        store_id: scope.store_id,
        market: scope.market,
        captured_at,
        // A non-integer or missing quantity becomes `invalid_line` in the rules.
        quantity: quantity ?? 0,
        total: minorOf(item.total) ?? INVALID,
        currency: "eur",
        vat_bp: vatBpOf(item.tax_lines),
      })
    }
  }
  if (out.lines.length + out.skipped_lines > MAX_ORDER_LINES)
    throw periodTooLarge()
  out.lines.sort((a, b) =>
    a.captured_at === b.captured_at
      ? cmp(a.line_id, b.line_id)
      : cmp(a.captured_at, b.captured_at)
  )
  return out
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Reads the captured lines of one store, market and Amsterdam period. */
export async function readOrderLines(
  source: Pick<MeasurementSource, "regions" | "orders">,
  q: { store_id: string; market: Market; from: string; to: string }
): Promise<OrderRead> {
  const { start, end } = periodRange(q.from, q.to)
  const region_ids = marketRegionIds(await source.regions(), q.market)
  if (region_ids.length === 0) return empty()
  const orders = await source.orders({
    store_id: q.store_id,
    region_ids,
    created_from: new Date(start.getTime() - CAPTURE_LAG_MS),
    created_to: end,
  })
  return orderLinesFrom(orders, { ...q, region_ids, start, end })
}
