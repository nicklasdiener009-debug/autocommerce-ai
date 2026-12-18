import {
  isSettled,
  orderLineContribution,
  productMeasurement,
  shippingNetRevenue,
  splitOrderFee,
  splitShippingRevenue,
} from "../rules"
import {
  MEASUREMENT_RULES_VERSION,
  MEASUREMENT_TIME_ZONE,
  ORDER_CONTRIBUTION_FORMULA_ID,
  type Market,
  type OrderLineInput,
  type OrderLineResult,
  type ProductMeasurement,
} from "../types"
import { cartCounts, type CartCountPorts, type CartCountsResult } from "./carts"
import { chargebackTotals } from "../../finance/chargebacks"
import { readCosts, type LineCosts } from "./costs"
import {
  COUNTED_PAYMENT_PROVIDERS,
  INVALID,
  readOrderLines,
  type OrderFacts,
} from "./orders"
import type { MeasurementSource } from "./ports"
import { readRefunds, shippingRefundsFrom } from "./refunds"
import { periodRange } from "./time"

/**
 * The measurement of one store, market and Amsterdam period (contract 8.1):
 * captured order lines, costs on the order date and refund states go
 * through `order-contribution-v2` (v1 plus customer-paid shipping, 4.7.2
 * PROPOSED) per line and `measurement-v1` per
 * product. Only reads; it never publishes, reprices or changes an order.
 */

/**
 * The store runs in Stripe TEST mode only (D-020): `assertNoLiveStripeKeys`
 * (`modules/stripe-checkout/guard.ts`) refuses to start with a live key. So
 * every number is test data until a live mode exists.
 */
export const STRIPE_TEST_MODE = true

export type MeasurementQuery = {
  store_id: string
  market: Market
  /** First and last Amsterdam calendar day, both included. */
  from: string
  to: string
}

/** Holds product, store and market only: no order, line or customer ID. */
export type MeasurementResult = {
  store_id: string
  market: Market
  from: string
  to: string
  time_zone: typeof MEASUREMENT_TIME_ZONE
  /** First instant of the period and first instant after it. */
  period_start: string
  period_end: string
  rule_version: typeof MEASUREMENT_RULES_VERSION
  formula_id: typeof ORDER_CONTRIBUTION_FORMULA_ID
  generated_at: string
  test_data: boolean
  /** Captured lines without a product or variant, in no product. */
  skipped_lines: number
  products: ProductMeasurement[]
  /**
   * Cart and checkout counts per product of this report (D-033 (2)). Only
   * present when the caller passed `CartCountsWiring`. `{ disabled:
   * "cart_counts_disabled" }` while the store's switch is off.
   */
  cart_counts?: CartCountsResult | { error: "cart_counts_unavailable" }
  /**
   * Which payment providers were counted (4.7.1). `unknown` lists orders of
   * the period with a captured payment of any other provider: they are in
   * no product and no total.
   */
  payment_providers: {
    /**
     * `captured_minor`: captured money of the counted orders through this
     * provider, VAT and shipping included (null when an amount is
     * unreadable), so revenue resting on an admin's "marked as paid" shows.
     */
    counted: {
      provider_id: string
      label: string
      paid_orders: number
      captured_minor: string | null
    }[]
    unknown: { provider_id: string; uncounted_orders: number }[]
    /** Orders of the scope with a captured payment whose time is unreadable (not counted). */
    unreadable_capture_orders: number
  }
  /**
   * Chargebacks and reversals of the counted orders, from the finance
   * ledger (confirmed entries at their net after corrections), VAT included
   * like `revenue`. They are a store line: never split over products and
   * never part of a product's contribution.
   */
  chargebacks: {
    source: "finance_ledger"
    currency: "eur"
    orders_with_chargebacks: number
    /** Money out, zero or negative. */
    chargebacks_minor: string
    /** Won disputes, zero or positive. */
    reversals_minor: string
    net_minor: string
    /** Entries not counted: not confirmed yet, or not in EUR. */
    unconfirmed_entries: number
    other_currency_entries: number
  }
  /**
   * Store lines, all VAT included. `revenue` is the products' revenue
   * (lines with a product, no shipping). `orders_gross_minor` is the counted
   * orders' captured money (shipping and skipped lines included), the same
   * basis as a chargeback; null when an amount is unreadable. Chargebacks
   * count in the period the order was captured in (cohort view), not the
   * dispute date. A negative result is flagged.
   */
  store_totals: {
    revenue: string
    orders_gross_minor: string | null
    chargebacks_net_minor: string
    orders_gross_after_chargebacks_minor: string | null
    /**
     * order-contribution-v2 (4.7.2, PROPOSED): the counted orders'
     * customer-paid shipping without VAT, after the shipping refunds
     * recorded by the report time; null when any order's shipping cannot
     * be read. Already inside the products' contributions, split by line
     * value; shown here as its own line.
     */
    shipping_revenue_excl_vat_minor: string | null
    flags: "chargebacks_exceed_orders_gross"[]
  }
}

/** A counted provider's captured money as text; "0" without orders, null when unreadable. */
function capturedOf(
  m: Map<string, bigint | null>,
  provider_id: string
): string | null {
  if (!m.has(provider_id)) return "0"
  const v = m.get(provider_id)
  return v === null || v === undefined ? null : String(v)
}

/** Turns the cart counts on for one report: store profile ID plus read ports. */
export type CartCountsWiring = { store: string; ports: CartCountPorts }

const AMOUNT = /^(0|[1-9]\d*)$/

/**
 * Fee share per line of one order (accepted rule, review of c95d787):
 * - every line has an entered fee: the entries (`actual`);
 * - no line has one: the market's fee rule on the order total, split over
 *   the lines by value (`splitOrderFee`, `estimated`); null when no rule;
 * - only some lines have one: the others get null (`payment_fee_missing`),
 *   since the rest of the real fee is unknown.
 * When the order total or any line total is not an amount, every line gets
 * `INVALID` (so `invalid_line`): the order cannot be measured.
 */
export function feeShares(
  order: OrderFacts | undefined,
  lines: OrderLineInput[],
  costs: Map<string, LineCosts>
): Map<string, string | null> {
  const out = new Map<string, string | null>()
  const total = order?.order_total ?? null
  if (
    total === null ||
    !AMOUNT.test(total) ||
    lines.some((l) => !AMOUNT.test(l.total))
  ) {
    for (const l of lines) out.set(l.line_id, INVALID)
    return out
  }
  const entered = lines.map(
    (l) => costs.get(l.line_id)?.fee_share_entered ?? null
  )
  // All entered: the entries. Some entered: the others stay null.
  if (entered.some((e) => e !== null)) {
    lines.forEach((l, i) => out.set(l.line_id, entered[i]))
    return out
  }
  const rule = costs.get(lines[0].line_id)?.costs
  const split =
    rule && rule.fee_bp !== null && rule.fee_fixed !== null
      ? splitOrderFee(
          total,
          rule.fee_bp,
          rule.fee_fixed,
          lines.map((l) => l.total)
        )
      : null
  lines.forEach((l, i) => out.set(l.line_id, split?.[i] ?? null))
  return out
}

/**
 * An order's customer-paid shipping without VAT, after its recorded
 * shipping refunds (`shippingNetRevenue`); "0" when the customer paid no
 * shipping and no method is readable; null when it cannot be read.
 */
export function orderShippingNet(
  order: OrderFacts | undefined,
  refunds: ReadonlyMap<string, string>
): bigint | null {
  if (!order) return null
  if (order.shipping_methods === null)
    return order.customer_paid_shipping ? null : 0n
  try {
    return shippingNetRevenue(order.shipping_methods, refunds)
  } catch {
    return null
  }
}

/**
 * order-contribution-v2 shipping share per line of one order
 * (`splitShippingRevenue` over the counted lines by value); every line
 * gets null when the income or a line total cannot be read.
 */
export function shippingShares(
  net: bigint | null,
  lines: OrderLineInput[]
): Map<string, string | null> {
  const out = new Map<string, string | null>()
  let split: string[] | null = null
  if (net !== null && lines.every((l) => AMOUNT.test(l.total))) {
    try {
      split = splitShippingRevenue(
        net,
        lines.map((l) => l.total)
      )
    } catch {
      split = null
    }
  }
  lines.forEach((l, i) => out.set(l.line_id, split?.[i] ?? null))
  return out
}

/** Runs the reads and rules; `now` is the report time (settled, entries as of). */
export async function buildMeasurement(
  source: MeasurementSource,
  q: MeasurementQuery,
  now: Date,
  carts?: CartCountsWiring
): Promise<MeasurementResult> {
  const { start, end } = periodRange(q.from, q.to)
  const read = await readOrderLines(source, q)
  const order_ids = [...read.orders.keys()].sort()
  const method_ids = [...read.orders.values()].flatMap((o) =>
    (o.shipping_methods ?? []).map((m) => m.method_id)
  )
  const [costs, refunds, ship_entries, ledger] = await Promise.all([
    readCosts(source, read.lines, now),
    readRefunds(source, q.store_id, read.lines, now),
    method_ids.length
      ? source.refundsForLines(method_ids)
      : Promise.resolve([]),
    order_ids.length
      ? source.chargebackEntries(q.store_id, order_ids)
      : Promise.resolve([]),
  ])
  // Entries recorded after the report time do not count yet (reads the same later).
  const counted = new Set(order_ids)
  const cb = chargebackTotals(
    ledger.filter(
      (e) =>
        e.store_id === q.store_id &&
        e.order_id !== null &&
        counted.has(e.order_id) &&
        new Date(e.recorded_at).getTime() <= now.getTime()
    ),
    "eur"
  )

  const by_order = new Map<string, OrderLineInput[]>()
  for (const l of read.lines)
    by_order.set(l.order_id, [...(by_order.get(l.order_id) ?? []), l])

  const ship_refunds = shippingRefundsFrom(
    q.store_id,
    method_ids,
    ship_entries,
    now
  )
  const ship_net = new Map<string, bigint | null>()
  for (const [order_id, order] of read.orders)
    ship_net.set(order_id, orderShippingNet(order, ship_refunds))

  const results = new Map<string, OrderLineResult>()
  for (const [order_id, lines] of by_order) {
    const order = read.orders.get(order_id)
    const shares = feeShares(order, lines, costs)
    const ship = shippingShares(ship_net.get(order_id) ?? null, lines)
    for (const line of lines) {
      const c = costs.get(line.line_id) as LineCosts
      results.set(
        line.line_id,
        orderLineContribution(
          line,
          c.costs,
          shares.get(line.line_id) ?? null,
          refunds.get(line.line_id) ?? { status: "unknown" },
          {
            settled: isSettled(line.captured_at, now),
            customer_paid_shipping: order?.customer_paid_shipping ?? true,
            shipping_share: ship.get(line.line_id) ?? null,
          }
        )
      )
    }
  }

  const by_product = new Map<string, OrderLineInput[]>()
  for (const l of read.lines)
    by_product.set(l.product_id, [...(by_product.get(l.product_id) ?? []), l])
  const products = [...by_product.keys()].sort().map((product_id) => {
    const lines = by_product.get(product_id) as OrderLineInput[]
    return productMeasurement(
      lines,
      lines.map((l) => results.get(l.line_id) as OrderLineResult),
      now,
      { test_data: STRIPE_TEST_MODE }
    )
  })

  // Optional section: a failed cart read marks it unavailable, not the report.
  let cart_counts:
    CartCountsResult | { error: "cart_counts_unavailable" } | undefined
  if (carts) {
    try {
      cart_counts = await cartCounts(
        // No product list: carted but unsold products count too.
        { store: carts.store, from: start, to: end },
        carts.ports
      )
    } catch {
      cart_counts = { error: "cart_counts_unavailable" }
    }
  }

  const revenue = products.reduce((a, p) => a + BigInt(p.revenue), 0n)
  // Counted orders' captured money: the basis a chargeback is on.
  let gross: bigint | null = 0n
  for (const o of read.orders.values())
    gross =
      gross === null || o.order_total === null || !/^\d+$/.test(o.order_total)
        ? null
        : gross + BigInt(o.order_total)

  let ship_total: bigint | null = 0n
  // Only orders with a counted line: the total equals the lines' shares.
  for (const order_id of by_order.keys()) {
    const v = ship_net.get(order_id) ?? null
    ship_total = ship_total === null || v === null ? null : ship_total + v
  }

  return {
    store_id: q.store_id,
    market: q.market,
    from: q.from,
    to: q.to,
    time_zone: MEASUREMENT_TIME_ZONE,
    period_start: start.toISOString(),
    period_end: end.toISOString(),
    rule_version: MEASUREMENT_RULES_VERSION,
    formula_id: ORDER_CONTRIBUTION_FORMULA_ID,
    generated_at: now.toISOString(),
    test_data: STRIPE_TEST_MODE,
    skipped_lines: read.skipped_lines,
    products,
    ...(cart_counts ? { cart_counts } : {}),
    payment_providers: {
      counted: Object.keys(COUNTED_PAYMENT_PROVIDERS)
        .sort()
        .map((provider_id) => ({
          provider_id,
          label: COUNTED_PAYMENT_PROVIDERS[provider_id],
          paid_orders: read.providers.get(provider_id) ?? 0,
          captured_minor: capturedOf(read.provider_captured, provider_id),
        })),
      unknown: [...read.unknown_providers.keys()].sort().map((provider_id) => ({
        provider_id,
        uncounted_orders: read.unknown_providers.get(provider_id) as number,
      })),
      unreadable_capture_orders: read.unreadable_capture_orders,
    },
    chargebacks: {
      source: "finance_ledger",
      currency: "eur",
      orders_with_chargebacks: cb.orders,
      chargebacks_minor: String(cb.chargebacks_minor),
      reversals_minor: String(cb.reversals_minor),
      net_minor: String(cb.net_minor),
      unconfirmed_entries: cb.unconfirmed_entries,
      other_currency_entries: cb.other_currency_entries,
    },
    store_totals: {
      revenue: String(revenue),
      orders_gross_minor: gross === null ? null : String(gross),
      chargebacks_net_minor: String(cb.net_minor),
      orders_gross_after_chargebacks_minor:
        gross === null ? null : String(gross + cb.net_minor),
      shipping_revenue_excl_vat_minor:
        ship_total === null ? null : String(ship_total),
      flags:
        gross !== null && gross + cb.net_minor < 0n
          ? ["chargebacks_exceed_orders_gross"]
          : [],
    },
  }
}
