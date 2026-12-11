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
import { readCosts, type LineCosts } from "./costs"
import { INVALID, readOrderLines, type OrderFacts } from "./orders"
import type { MeasurementSource } from "./ports"
import { readRefunds } from "./refunds"
import { periodRange } from "./time"

/**
 * The measurement of one store, market and Amsterdam period (contract 8.1):
 * captured order lines, costs on the order date and refund states go
 * through `order-contribution-v1` per line and `measurement-v1` per
 * product. Only reads; it never publishes, reprices or changes an order.
 */

/** The store only runs in Stripe TEST mode (D-020), so every number is test data. */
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
}

const AMOUNT = /^(0|[1-9]\d*)$/

/**
 * Fee share per line of one order: the market's fee rule on the order total,
 * split over its lines by value (`splitOrderFee`); a line with an entered
 * fee uses that value. null when the rule is missing; `INVALID` (so the
 * line becomes `invalid_line`) when the order total or a line total is not
 * an amount, since the split cannot be made.
 */
export function feeShares(
  order: OrderFacts | undefined,
  lines: OrderLineInput[],
  costs: Map<string, LineCosts>
): Map<string, string | null> {
  const out = new Map<string, string | null>()
  const rule = lines
    .map((l) => costs.get(l.line_id))
    .find((c) => c && c.fee_share_entered === null)?.costs
  let split: string[] | null = null
  let broken = false
  if (rule && rule.fee_bp !== null && rule.fee_fixed !== null) {
    const total = order?.order_total ?? null
    if (
      total === null ||
      !AMOUNT.test(total) ||
      lines.some((l) => !AMOUNT.test(l.total))
    )
      broken = true
    else
      split = splitOrderFee(
        total,
        rule.fee_bp,
        rule.fee_fixed,
        lines.map((l) => l.total)
      )
  }
  lines.forEach((l, i) => {
    const entered = costs.get(l.line_id)?.fee_share_entered ?? null
    out.set(l.line_id, entered ?? (broken ? INVALID : (split?.[i] ?? null)))
  })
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
  const [costs, refunds] = await Promise.all([
    readCosts(source, read.lines, now),
    readRefunds(source, q.store_id, read.lines, now),
  ])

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
  }
}
