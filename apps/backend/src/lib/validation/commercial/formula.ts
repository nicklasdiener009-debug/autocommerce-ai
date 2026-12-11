/**
 * `contribution-v1` (product-lifecycle.md section 7.1): one variant, one
 * market, integer minor units. BigInt only; no float or `number` arithmetic.
 */

import { MedusaError } from "@medusajs/framework/utils"

const BP = 10000n

const invalid = (message: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, message)

export type ContributionInput = {
  /** Customer price including VAT, minor units, greater than 0. */
  gross_price: bigint
  /** VAT in basis points, 0 or more. */
  vat_bp: bigint
  /** Supplier cost excluding VAT, minor units, 0 or more. */
  net_cost: bigint
  shipping_cost: bigint
  fee_bp: bigint
  fee_fixed: bigint
}

/** Every intermediate value as a decimal string. */
export type ContributionResult = {
  gross_price: string
  vat_bp: string
  net_price: string
  net_cost: string
  shipping_cost: string
  fee_bp: string
  fee_fixed: string
  payment_fee: string
  contribution: string
  margin_bp: string
}

/**
 * @throws MedusaError (INVALID_DATA) when the inputs break the preconditions above; the
 * evaluator checks them first and reports a blocked or failed pair instead.
 */
export function contribution(input: ContributionInput): ContributionResult {
  const { gross_price, vat_bp, net_cost, shipping_cost, fee_bp, fee_fixed } =
    input
  if (gross_price <= 0n) throw invalid("gross_price must be positive")
  if (vat_bp < 0n) throw invalid("vat_bp must not be negative")
  if (net_cost < 0n || shipping_cost < 0n || fee_bp < 0n || fee_fixed < 0n) {
    throw invalid("costs and fees must not be negative")
  }
  // net_price = round_half_up(gross * 10000 / (10000 + vat)); all positive.
  const divisor = BP + vat_bp
  const net_price = (2n * gross_price * BP + divisor) / (2n * divisor)
  if (net_price <= 0n) throw invalid("net_price must be positive")
  // payment_fee = ceil(gross * fee_bp / 10000) + fee_fixed
  const payment_fee = (gross_price * fee_bp + BP - 1n) / BP + fee_fixed
  const contribution = net_price - net_cost - shipping_cost - payment_fee
  // BigInt division truncates toward zero, as the contract requires.
  const margin_bp = (contribution * BP) / net_price
  return {
    gross_price: String(gross_price),
    vat_bp: String(vat_bp),
    net_price: String(net_price),
    net_cost: String(net_cost),
    shipping_cost: String(shipping_cost),
    fee_bp: String(fee_bp),
    fee_fixed: String(fee_fixed),
    payment_fee: String(payment_fee),
    contribution: String(contribution),
    margin_bp: String(margin_bp),
  }
}
