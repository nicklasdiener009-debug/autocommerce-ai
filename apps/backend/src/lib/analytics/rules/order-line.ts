import { contribution } from "../../validation/commercial"
import type {
  MissingReason,
  OrderLineCosts,
  OrderLineInput,
  OrderLineResult,
  RefundState,
} from "../types"
import { MISSING_REASONS } from "../types"
import { labelFor } from "./label"

const BP = 10000n

export type OrderLineOptions = {
  /**
   * The order is settled (`isSettled`). An unsettled line is `delayed`
   * unless something is missing.
   */
  settled: boolean
  /**
   * The customer paid for shipping. Without `shipping_share` that income
   * cannot be counted (order-contribution-v1, measurement-spike.md 3.2), so
   * the line is `incomplete` with the reason `customer_paid_shipping`.
   */
  customer_paid_shipping?: boolean
  /**
   * `order-contribution-v2` (commerce-operations.md 4.7.2, PROPOSED): the
   * line's share of the order's customer-paid shipping without VAT and
   * after shipping refunds (`splitShippingRevenue`). Given (a string), it is
   * added to the contribution and `customer_paid_shipping` is no reason;
   * null means the shipping income cannot be read (reason
   * `customer_paid_shipping` when the customer paid shipping). Omitted:
   * v1 behaviour.
   */
  shipping_share?: string | null
}

/** Missing reasons in the fixed order of `MISSING_REASONS`, without duplicates. */
export function sortReasons(reasons: Iterable<MissingReason>): MissingReason[] {
  const set = new Set(reasons)
  return MISSING_REASONS.filter((r) => set.has(r))
}

const NON_NEGATIVE = /^(0|[1-9]\d*)$/

/**
 * `order-contribution-v1` for one order line: one `contribution-v1` call with
 * the line total as `gross_price`, the line's charged rate, unit cost and
 * unit shipping times quantity, `fee_bp = 0` and the line's fee share as
 * `fee_fixed`, minus refunds (already without VAT). Any missing input gives
 * `contribution: null` with its reason, never 0.
 *
 * A malformed line (quantity not a positive integer, or any amount that is
 * not a non-negative integer string, such as a negative total) never throws:
 * it gets `contribution: null` and the reason `invalid_line`, so one bad line
 * cannot abort a report. Its revenue is the total when that is a valid
 * amount, otherwise "0".
 *
 * A line whose net price rounds to 0 (for example a fully discounted line)
 * is refused by `contribution()`; its contribution is the same formula worked
 * out with `net_price = 0`: minus costs, fee share and refunds.
 *
 * @param fee_share the line's share from `splitOrderFee`, or null when the
 *   market has no payment fee rule.
 */
export function orderLineContribution(
  line: OrderLineInput,
  costs: OrderLineCosts,
  fee_share: string | null,
  refunds: RefundState,
  options: OrderLineOptions
): OrderLineResult {
  const reasons: MissingReason[] = []
  let invalid_line = false
  /** null for a missing value; a malformed one also marks the line invalid. */
  const parse = (value: string | null): bigint | null => {
    if (value === null) return null
    if (!NON_NEGATIVE.test(value)) {
      invalid_line = true
      return null
    }
    return BigInt(value)
  }

  const units_ok = Number.isSafeInteger(line.quantity) && line.quantity > 0
  if (!units_ok) invalid_line = true
  const gross = parse(line.total)
  const vat = parse(line.vat_bp)
  const unit_cost = parse(costs.unit_cost)
  const unit_shipping = parse(costs.unit_shipping)
  const fee = parse(fee_share)
  const refund =
    refunds.status === "checked" ? parse(refunds.amount_excl_vat) : null

  if (line.vat_bp === null) reasons.push("tax_rate_missing")
  if (costs.unit_cost === null || costs.unit_cost_reason !== null) {
    reasons.push(costs.unit_cost_reason ?? "supplier_cost_missing")
  }
  if (costs.unit_shipping === null) reasons.push("shipping_cost_missing")
  if (fee_share === null || costs.fee_bp === null || costs.fee_fixed === null) {
    reasons.push("payment_fee_missing")
  }
  if (refunds.status === "unknown") reasons.push("refunds_not_checked")
  const v2 = options.shipping_share !== undefined
  const ship = v2 ? parse(options.shipping_share ?? null) : 0n
  if (options.customer_paid_shipping && (!v2 || ship === null))
    reasons.push("customer_paid_shipping")
  if (invalid_line) reasons.push("invalid_line")

  const sorted = sortReasons(reasons)
  const label = labelFor({
    reasons: sorted,
    settled: options.settled,
    // actual only when cost, shipping and fee are all actual.
    inputs: [costs.unit_cost_label, costs.unit_shipping_label, costs.fee_label],
  })
  const base = {
    line_id: line.line_id,
    product_id: line.product_id,
    quantity: line.quantity,
    revenue: gross === null ? "0" : String(gross),
    fee_share: fee === null ? null : String(fee),
    refunds: refund === null ? null : String(refund),
    ...(v2 ? { shipping_revenue: ship === null ? null : String(ship) } : {}),
    label,
    reasons: sorted,
  }
  if (sorted.length > 0) return { ...base, contribution: null }

  // No reason means every input above is present and well formed.
  const units = BigInt(line.quantity)
  const gross_price = gross as bigint
  const vat_bp = vat as bigint
  const fee_fixed = fee as bigint
  const net_cost = (unit_cost as bigint) * units
  const shipping_cost = (unit_shipping as bigint) * units
  // contribution-v1's net price rounding; 0 only for a (near) free line.
  const divisor = BP + vat_bp
  const net_price = (2n * gross_price * BP + divisor) / (2n * divisor)
  const before_refunds =
    net_price === 0n
      ? 0n - net_cost - shipping_cost - fee_fixed
      : BigInt(
          contribution({
            gross_price,
            vat_bp,
            net_cost,
            shipping_cost,
            fee_bp: 0n,
            fee_fixed,
          }).contribution
        )
  // v2: customer-paid shipping without VAT, after shipping refunds (0 in v1).
  const shipping_income = ship ?? 0n
  return {
    ...base,
    contribution: String(before_refunds - (refund as bigint) + shipping_income),
  }
}
