import { contribution } from "../../validation/commercial"
import type {
  MissingReason,
  OrderLineCosts,
  OrderLineInput,
  OrderLineResult,
  RefundState,
} from "../types"
import { MISSING_REASONS } from "../types"
import { amount, quantity } from "./amounts"
import { labelFor } from "./label"

const BP = 10000n

export type OrderLineOptions = {
  /**
   * The customer paid for shipping. How that income is shared is not decided
   * (measurement-spike.md section 3.2), so the line is `incomplete`.
   */
  customer_paid_shipping?: boolean
}

/** Missing reasons in the fixed order of `MISSING_REASONS`, without duplicates. */
export function sortReasons(reasons: Iterable<MissingReason>): MissingReason[] {
  const set = new Set(reasons)
  return MISSING_REASONS.filter((r) => set.has(r))
}

/**
 * `order-contribution-v1` for one order line: one `contribution-v1` call with
 * the line total as `gross_price`, the line's charged rate, unit cost and
 * unit shipping times quantity, `fee_bp = 0` and the line's fee share as
 * `fee_fixed`, minus refunds (already without VAT). Any missing input gives
 * `contribution: null` with its reason, never 0.
 *
 * A line whose net price rounds to 0 (for example a fully discounted line)
 * is refused by `contribution()`; its contribution is the same formula worked
 * out with `net_price = 0`: minus costs, fee share and refunds.
 *
 * @param fee_share the line's share from `splitOrderFee`, or null when the
 *   market has no payment fee rule.
 * @throws MedusaError (INVALID_DATA) on a malformed amount or quantity.
 */
export function orderLineContribution(
  line: OrderLineInput,
  costs: OrderLineCosts,
  fee_share: string | null,
  refunds: RefundState,
  options: OrderLineOptions = {}
): OrderLineResult {
  const units = quantity(line.quantity)
  const gross = amount(line.total, "total")
  const reasons: MissingReason[] = []

  if (line.vat_bp === null) reasons.push("tax_rate_missing")
  if (costs.unit_cost === null || costs.unit_cost_reason !== null) {
    reasons.push(costs.unit_cost_reason ?? "supplier_cost_missing")
  }
  if (costs.unit_shipping === null) reasons.push("shipping_cost_missing")
  if (fee_share === null || costs.fee_bp === null || costs.fee_fixed === null) {
    reasons.push("payment_fee_missing")
  }
  if (refunds.status === "unknown") reasons.push("refunds_not_checked")
  if (options.customer_paid_shipping) reasons.push("customer_paid_shipping")

  // Validate whatever is present, even when the line is incomplete.
  const vat = line.vat_bp === null ? null : amount(line.vat_bp, "vat_bp")
  const unit_cost =
    costs.unit_cost === null ? null : amount(costs.unit_cost, "unit_cost")
  const unit_shipping =
    costs.unit_shipping === null
      ? null
      : amount(costs.unit_shipping, "unit_shipping")
  const fee = fee_share === null ? null : amount(fee_share, "fee_share")
  const refund =
    refunds.status === "checked"
      ? amount(refunds.amount_excl_vat, "amount_excl_vat")
      : null

  const sorted = sortReasons(reasons)
  const label = labelFor({
    reasons: sorted,
    settled: true,
    // actual only when cost, shipping and fee are all actual.
    inputs: [costs.unit_cost_label, costs.unit_shipping_label, costs.fee_label],
  })
  const base = {
    line_id: line.line_id,
    product_id: line.product_id,
    quantity: line.quantity,
    revenue: String(gross),
    fee_share: fee === null ? null : String(fee),
    refunds: refund === null ? null : String(refund),
    label,
    reasons: sorted,
  }
  if (sorted.length > 0) return { ...base, contribution: null }

  // No reason means every input above is present.
  const vat_bp = vat as bigint
  const fee_fixed = fee as bigint
  const net_cost = (unit_cost as bigint) * units
  const shipping_cost = (unit_shipping as bigint) * units
  // contribution-v1's net price rounding; 0 only for a (near) free line.
  const divisor = BP + vat_bp
  const net_price = (2n * gross * BP + divisor) / (2n * divisor)
  const before_refunds =
    net_price === 0n
      ? 0n - net_cost - shipping_cost - fee_fixed
      : BigInt(
          contribution({
            gross_price: gross,
            vat_bp,
            net_cost,
            shipping_cost,
            fee_bp: 0n,
            fee_fixed,
          }).contribution
        )
  return { ...base, contribution: String(before_refunds - (refund as bigint)) }
}
