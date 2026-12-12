import {
  isSettled,
  orderLineContribution,
  productMeasurement,
  splitOrderFee,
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
import { chargebackTotals } from "../../finance/chargebacks"
import { readCosts, type LineCosts } from "./costs"
import {
  COUNTED_PAYMENT_PROVIDERS,
  INVALID,
  readOrderLines,
  type OrderFacts,
} from "./orders"
import type { MeasurementSource } from "./ports"
import { readRefunds } from "./refunds"
import { periodRange } from "./time"

/**
 * The measurement of one store, market and Amsterdam period (contract 8.1):
 * captured order lines, costs on the order date and refund states go
 * through `order-contribution-v1` per line and `measurement-v1` per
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
   * Which payment providers were counted (4.7.1). `unknown` lists orders of
   * the period with a captured payment of any other provider: they are in
   * no product and no total.
   */
  payment_providers: {
    counted: { provider_id: string; label: string; paid_orders: number }[]
    unknown: { provider_id: string; uncounted_orders: number }[]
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
  /** Store lines: product revenue (VAT included) plus the net chargebacks. */
  store_totals: {
    revenue: string
    chargebacks_net_minor: string
    revenue_after_chargebacks: string
  }
}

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

/** Runs the reads and rules; `now` is the report time (settled, entries as of). */
export async function buildMeasurement(
  source: MeasurementSource,
  q: MeasurementQuery,
  now: Date
): Promise<MeasurementResult> {
  const { start, end } = periodRange(q.from, q.to)
  const read = await readOrderLines(source, q)
  const order_ids = [...read.orders.keys()].sort()
  const [costs, refunds, ledger] = await Promise.all([
    readCosts(source, read.lines, now),
    readRefunds(source, q.store_id, read.lines, now),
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

  const results = new Map<string, OrderLineResult>()
  for (const [order_id, lines] of by_order) {
    const order = read.orders.get(order_id)
    const shares = feeShares(order, lines, costs)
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

  const revenue = products.reduce((a, p) => a + BigInt(p.revenue), 0n)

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
    payment_providers: {
      counted: Object.keys(COUNTED_PAYMENT_PROVIDERS)
        .sort()
        .map((provider_id) => ({
          provider_id,
          label: COUNTED_PAYMENT_PROVIDERS[provider_id],
          paid_orders: read.providers.get(provider_id) ?? 0,
        })),
      unknown: [...read.unknown_providers.keys()].sort().map((provider_id) => ({
        provider_id,
        uncounted_orders: read.unknown_providers.get(provider_id) as number,
      })),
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
      chargebacks_net_minor: String(cb.net_minor),
      revenue_after_chargebacks: String(revenue + cb.net_minor),
    },
  }
}
