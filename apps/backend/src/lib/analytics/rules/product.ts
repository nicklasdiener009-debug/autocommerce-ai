import { NOT_INCLUDED } from "../../validation/commercial"
import type {
  MissingReason,
  OrderLineInput,
  OrderLineResult,
  ProductMeasurement,
} from "../types"
import { SMALL_NUMBER_RULES } from "../types"
import { invalid, signedAmount } from "./amounts"
import { labelFor } from "./label"
import { sortReasons } from "./order-line"
import { poissonRange, type PoissonRange } from "./poisson"

const DAY_MS = 24 * 60 * 60 * 1000

export type ProductMeasurementOptions = {
  /** Stripe is in TEST mode. Defaults to true until a live mode exists. */
  test_data?: boolean
}

/**
 * `ProductMeasurement` plus the 95 % range of settled orders. `types.ts` has
 * no field for the range yet (reported to the CEO), so it is carried here.
 */
export type ProductMeasurementResult = ProductMeasurement & {
  /** Only from `min_settled_orders` settled orders; otherwise null. */
  settled_orders_range: PoissonRange | null
}

function capturedMs(line: OrderLineInput): number {
  const ms = Date.parse(line.captured_at)
  if (Number.isNaN(ms)) throw invalid("captured_at must be an ISO time")
  return ms
}

/**
 * `measurement-v1` numbers for one product in one store and market. An order
 * is settled when it was captured at least `settle_days` × 24 h before `now`.
 * `contribution_total` is set only when every line is complete. The verdict
 * is `loss_per_sale` as soon as one complete line is negative, otherwise
 * `not_enough_data` below `min_settled_orders` settled orders, else `review`;
 * it never says stop or scale.
 *
 * @param lines every captured line of the product in the period.
 * @param results `orderLineContribution` for each line, matched by `line_id`.
 * @param now the report time (no clock is read here).
 * @throws MedusaError (INVALID_DATA) on no lines, mixed product, store or
 *   market, or a missing or extra result.
 */
export function productMeasurement(
  lines: readonly OrderLineInput[],
  results: readonly OrderLineResult[],
  now: Date,
  options: ProductMeasurementOptions = {}
): ProductMeasurementResult {
  if (lines.length === 0) throw invalid("a measurement needs at least one line")
  const now_ms = now.getTime()
  if (Number.isNaN(now_ms)) throw invalid("now must be a valid time")
  const [first] = lines
  const by_line = new Map(results.map((r) => [r.line_id, r]))
  if (by_line.size !== results.length || results.length !== lines.length) {
    throw invalid("each line needs exactly one result")
  }

  const orders = new Set<string>()
  const settled = new Set<string>()
  const unsettled = new Set<string>()
  const reasons: MissingReason[] = []
  const input_labels: OrderLineResult["label"][] = []
  let units = 0
  let revenue = 0n
  let complete_sum = 0n
  let complete_lines = 0
  let loss = false

  for (const line of lines) {
    if (
      line.product_id !== first.product_id ||
      line.store_id !== first.store_id ||
      line.market !== first.market
    ) {
      throw invalid("lines must share product, store and market")
    }
    const result = by_line.get(line.line_id)
    if (!result || result.product_id !== line.product_id) {
      throw invalid("each line needs exactly one result")
    }
    orders.add(line.order_id)
    const settle_ms = SMALL_NUMBER_RULES.settle_days * DAY_MS
    if (now_ms - capturedMs(line) >= settle_ms) settled.add(line.order_id)
    else unsettled.add(line.order_id)

    units += line.quantity
    revenue += signedAmount(result.revenue, "revenue")
    reasons.push(...result.reasons)
    input_labels.push(result.label)
    if (result.contribution !== null) {
      const value = signedAmount(result.contribution, "contribution")
      complete_sum += value
      complete_lines += 1
      if (value < 0n) loss = true
    }
  }

  // An order with one settled and one unsettled line cannot exist (one
  // capture time), but a duplicate order_id across times is not trusted.
  for (const id of unsettled) settled.delete(id)
  const settled_orders = settled.size
  const enough = settled_orders >= SMALL_NUMBER_RULES.min_settled_orders
  const sorted = sortReasons(reasons)
  const all_complete = complete_lines === lines.length

  return {
    product_id: first.product_id,
    store_id: first.store_id,
    market: first.market,
    paid_orders: orders.size,
    settled_orders,
    units,
    revenue: String(revenue),
    contribution_complete_lines: String(complete_sum),
    complete_lines,
    total_lines: lines.length,
    contribution_total: all_complete ? String(complete_sum) : null,
    verdict: loss ? "loss_per_sale" : enough ? "review" : "not_enough_data",
    label: labelFor({
      reasons: sorted,
      settled: unsettled.size === 0,
      inputs: input_labels,
    }),
    reasons: sorted,
    not_included: NOT_INCLUDED,
    test_data: options.test_data ?? true,
    settled_orders_range: enough ? poissonRange(settled_orders) : null,
  }
}
