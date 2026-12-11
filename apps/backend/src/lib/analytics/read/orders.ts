import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../checkout/constants"
import { isCapturedOrder } from "../../../modules/notifications/container"
import { MARKETS } from "../../validation/types"
import type { Market, OrderLineInput } from "../types"
import type { MeasurementSource, RawOrder, RawRegion } from "./ports"
import { periodRange } from "./time"

/**
 * Captured order lines of one store, market and period (contract 8.1).
 * Paid = `isCapturedOrder` (a completed payment collection with a captured
 * payment of our Stripe provider); the order date is the earliest such
 * capture. Records are read when a report runs, so a repeated webhook cannot
 * count an order twice. Nothing about the customer is read.
 */

/**
 * An order is created when the webhook completes the cart, right before or
 * at capture. Orders created up to this long before the period are read so a
 * late capture still lands in the right period. GUESS: 7 days.
 */
export const CAPTURE_LAG_MS = 7 * 24 * 60 * 60 * 1000

/** Per order: what the payment fee is computed from. */
export type OrderFacts = {
  order_id: string
  captured_at: string
  /** What the customer paid (captured Stripe amount), shipping included; null when unreadable. */
  order_total: string | null
  customer_paid_shipping: boolean
}

export type OrderRead = {
  lines: OrderLineInput[]
  orders: Map<string, OrderFacts>
  /** Captured lines without a product or variant; never in any product. */
  skipped_lines: number
}

/** Marker for a value Medusa returned that is not a usable amount. */
export const INVALID = "invalid"

/**
 * A Medusa EUR amount (major units: number, decimal string or BigNumber) to
 * integer cents as a decimal string; null when it is not a non-negative
 * finite number.
 */
export function minorOf(v: unknown): string | null {
  const text = decimalText(v)
  const m = text === null ? null : DECIMAL.exec(text)
  if (!m) return null
  const frac = (m[2] ?? "").padEnd(3, "0")
  // Half up on the third decimal, in BigInt so 1.005 is 101 cents.
  const cents =
    BigInt(m[1]) * 100n +
    BigInt(frac.slice(0, 2)) +
    (Number(frac[2]) >= 5 ? 1n : 0n)
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? String(cents) : null
}

const DECIMAL = /^(\d+)(?:\.(\d+))?$/

/** A Medusa amount as plain decimal text, or null. */
function decimalText(v: unknown): string | null {
  if (typeof v === "number")
    return Number.isFinite(v) && Math.abs(v) < 1e15
      ? String(Number(v.toFixed(6)))
      : null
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

/** Our captured Stripe payments of an order (the `isCapturedOrder` rule). */
function captures(order: RawOrder) {
  return (order.payment_collections ?? [])
    .filter((pc) => pc?.status === "completed")
    .flatMap((pc) => pc.payments ?? [])
    .filter(
      (p) => p?.provider_id === STRIPE_CHECKOUT_PROVIDER_ID && p?.captured_at
    )
}

/**
 * Pure: the lines of captured orders of one store and market regions with a
 * capture time in `[start, end)`.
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
  const out: OrderRead = { lines: [], orders: new Map(), skipped_lines: 0 }
  const seen = new Set<string>()
  for (const order of orders) {
    if (!order || seen.has(order.id)) continue
    seen.add(order.id)
    if (
      order.sales_channel_id !== scope.store_id ||
      !scope.region_ids.includes(order.region_id ?? "") ||
      String(order.currency_code ?? "").toLowerCase() !== "eur" ||
      !isCapturedOrder(order)
    )
      continue
    const paid = captures(order)
    const times = paid
      .map((p) => new Date(p.captured_at as string | Date).getTime())
      .filter((t) => !Number.isNaN(t))
    if (times.length === 0) continue
    const captured_ms = Math.min(...times)
    if (
      captured_ms < scope.start.getTime() ||
      captured_ms >= scope.end.getTime()
    )
      continue
    const captured_at = new Date(captured_ms).toISOString()

    let total: bigint | null = 0n
    for (const p of paid) {
      const m = minorOf(p.amount)
      total = m === null || total === null ? null : total + BigInt(m)
    }
    const shipping = minorOf(order.shipping_total)
    out.orders.set(order.id, {
      order_id: order.id,
      captured_at,
      order_total: total === null ? null : String(total),
      // An unreadable shipping total is treated as paid: the line is incomplete.
      customer_paid_shipping: shipping === null || shipping !== "0",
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
  if (region_ids.length === 0)
    return { lines: [], orders: new Map(), skipped_lines: 0 }
  const orders = await source.orders({
    store_id: q.store_id,
    region_ids,
    created_from: new Date(start.getTime() - CAPTURE_LAG_MS),
    created_to: end,
  })
  return orderLinesFrom(orders, { ...q, region_ids, start, end })
}
