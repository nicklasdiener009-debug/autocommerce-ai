import { amount, invalid } from "./amounts"

const BP = 10000n

/**
 * `order-contribution-v1` payment fee: `ceil(order_total * fee_bp / 10000) +
 * fee_fixed` once per order, split over the lines in proportion to their
 * totals. Each line first gets the rounded-down share; the leftover cents go
 * one each to the lines with the largest remainders, ties to the earlier line.
 * When every line total is 0 the lines count as equal. BigInt only.
 *
 * @returns one share per line, in line order, as decimal strings.
 * @throws MedusaError (INVALID_DATA) on a malformed amount or no lines.
 */
export function splitOrderFee(
  order_total: string,
  fee_bp: string,
  fee_fixed: string,
  line_totals: readonly string[]
): string[] {
  if (line_totals.length === 0) throw invalid("an order has at least one line")
  const total = amount(order_total, "order_total")
  const bp = amount(fee_bp, "fee_bp")
  const fixed = amount(fee_fixed, "fee_fixed")
  const parsed = line_totals.map((t) => amount(t, "line_total"))
  const sum = parsed.reduce((a, b) => a + b, 0n)
  const weights = sum === 0n ? parsed.map(() => 1n) : parsed
  const weight_sum = sum === 0n ? BigInt(parsed.length) : sum

  const fee = (total * bp + BP - 1n) / BP + fixed
  const floors = weights.map((w) => (fee * w) / weight_sum)
  const remainders = weights.map((w) => (fee * w) % weight_sum)
  let leftover = fee - floors.reduce((a, b) => a + b, 0n)

  // Largest remainder first; equal remainders keep line order.
  const order = remainders
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1))
  for (const { i } of order) {
    if (leftover === 0n) break
    floors[i] += 1n
    leftover -= 1n
  }
  return floors.map(String)
}
