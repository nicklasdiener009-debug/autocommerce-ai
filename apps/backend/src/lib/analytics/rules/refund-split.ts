import { amount, invalid } from "./amounts"

const BP = 10000n

/** One order line as the refund split sees it: total with VAT and its rate. */
export type RefundSplitLine = {
  line_id: string
  /** Line total after discounts, VAT included, integer cents. */
  total: string
  /** Charged VAT rate in basis points. */
  vat_bp: string
}

export type RefundSplit = {
  line_id: string
  /** Share of the refund, VAT included. */
  gross_minor: string
  /** The share without VAT: what a `refund_minor` entry holds. */
  excl_vat_minor: string
  vat_minor: string
}

/** Rule id written into the entries' provenance and the contract (4.7.1). */
export const REFUND_SPLIT_RULE = "refund-split-v1"

/**
 * Largest remainder: `amount` split over `weights` in proportion, cent-exact.
 * Each part first gets the rounded-down share; the leftover cents go one
 * each to the largest remainders, ties to the earlier index. A part never
 * exceeds its weight when `amount <= sum(weights)`. All-zero weights count
 * as equal.
 */
export function largestRemainder(
  total: bigint,
  weights: readonly bigint[]
): bigint[] {
  if (total < 0n || weights.some((w) => w < 0n))
    throw invalid("largestRemainder needs a non-negative total and weights")
  const sum = weights.reduce((a, b) => a + b, 0n)
  const w = sum === 0n ? weights.map(() => 1n) : weights
  const ws = sum === 0n ? BigInt(weights.length) : sum
  const parts = w.map((x) => (total * x) / ws)
  const rem = w.map((x) => (total * x) % ws)
  let left = total - parts.reduce((a, b) => a + b, 0n)
  const order = rem
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1))
  for (const { i } of order) {
    if (left === 0n) break
    parts[i] += 1n
    left -= 1n
  }
  return parts
}

/**
 * Highest averages (D'Hondt / Jefferson): `amount` split over `weights` one
 * cent at a time, each cent to the part with the largest `weight / (part +
 * 1)`, ties to the earlier index. Cent-exact and house-monotone: raising
 * `amount` never lowers a part, because the parts for `amount + 1` are the
 * parts for `amount` plus one cent (no Alabama paradox, MP-2C-02). Every
 * part is at least its rounded-down proportional share, and no part exceeds
 * its weight when `amount <= sum(weights)` (only weight / k >= 1 entries,
 * k <= weight, are taken). Weight-0 parts get 0. Computed from the
 * rounded-down shares plus at most `weights.length - 1` single cents.
 */
export function highestAverages(
  total: bigint,
  weights: readonly bigint[]
): bigint[] {
  if (total < 0n || weights.some((w) => w < 0n))
    throw invalid("highestAverages needs a non-negative total and weights")
  const sum = weights.reduce((a, b) => a + b, 0n)
  if (total > sum)
    throw invalid("highestAverages needs a total within the weights")
  if (sum === 0n) return weights.map(() => 0n)
  const parts = weights.map((w) => (total * w) / sum)
  let left = total - parts.reduce((a, b) => a + b, 0n)
  while (left > 0n) {
    let best = -1
    for (let i = 0; i < weights.length; i++) {
      if (weights[i] === 0n) continue
      // weights[i] / (parts[i] + 1) > weights[best] / (parts[best] + 1)
      if (
        best < 0 ||
        weights[i] * (parts[best] + 1n) > weights[best] * (parts[i] + 1n)
      )
        best = i
    }
    parts[best] += 1n
    left -= 1n
  }
  return parts
}

/** contribution-v1's net-of-VAT rounding (half up). */
const exclVat = (gross: bigint, vat_bp: bigint) => {
  const d = BP + vat_bp
  return (2n * gross * BP + d) / (2n * d)
}

/**
 * `refund-split-v1` (commerce-operations.md 4.7.1): one order-level refund,
 * VAT included, over the order's lines, without any operator choice.
 *
 * 1. Lines are taken in line ID order. The gross refund is split over them
 *    in proportion to their totals by highest averages (D'Hondt, ties to
 *    the earlier line; cent-exact; no line gets more than its total). This
 *    is monotonic: a larger cumulative refund never lowers a line's gross
 *    share (MP-2C-02; largest remainder could, the Alabama paradox).
 * 2. A fully refunded line (share = its total) gets exactly its revenue
 *    without VAT under contribution-v1 (half up on the line), so it keeps
 *    0 cents of contribution.
 * 3. Per VAT rate, the other lines share the rate's gross share without VAT
 *    rounded half up once (as on a credit note per rate), less what the
 *    fully refunded lines took, in proportion to their gross shares by
 *    largest remainder. So the entries add up to the per-rate amount, up to
 *    the cents a fully refunded line's own rounding moves.
 *
 * The refund is cumulative: it is the order's whole refund on its lines so
 * far, and every line gets a share (0 included), which replaces that line's
 * earlier `refund_minor`. Shipping is not a line: a refund above the line
 * totals is refused, never spread over shipping.
 *
 * @throws MedusaError (INVALID_DATA) on no lines, a malformed amount or
 * rate, a repeated line ID, or a refund above the line totals.
 */
export function splitOrderRefund(
  gross_refund: string,
  lines: readonly RefundSplitLine[]
): RefundSplit[] {
  if (lines.length === 0) throw invalid("an order has at least one line")
  const refund = amount(gross_refund, "gross_refund_minor")
  const sorted = [...lines].sort((a, b) =>
    a.line_id < b.line_id ? -1 : a.line_id > b.line_id ? 1 : 0
  )
  if (new Set(sorted.map((l) => l.line_id)).size !== sorted.length)
    throw invalid("line IDs must be unique")
  const totals = sorted.map((l) => amount(l.total, "line_total"))
  const rates = sorted.map((l) => amount(l.vat_bp, "vat_bp"))
  const sum = totals.reduce((a, b) => a + b, 0n)
  if (refund > sum)
    throw invalid("the refund is larger than the order's line totals")

  const gross =
    sum === 0n ? totals.map(() => 0n) : highestAverages(refund, totals)
  const excl = gross.map(() => 0n)
  for (const rate of [...new Set(rates)]) {
    const idx = rates.flatMap((r, i) => (r === rate ? [i] : []))
    // A fully refunded line refunds exactly its revenue without VAT
    // (contribution-v1's rounding), so it keeps 0 cents of contribution.
    const full = idx.filter((i) => gross[i] > 0n && gross[i] === totals[i])
    const rest = idx.filter((i) => !full.includes(i))
    for (const i of full) excl[i] = exclVat(gross[i], rate)
    const group = idx.reduce((a, i) => a + gross[i], 0n)
    const pinned = full.reduce((a, i) => a + excl[i], 0n)
    const restGross = rest.reduce((a, i) => a + gross[i], 0n)
    let target = exclVat(group, rate) - pinned
    if (target < 0n) target = 0n
    if (target > restGross) target = restGross
    const parts =
      restGross === 0n
        ? rest.map(() => 0n)
        : largestRemainder(
            target,
            rest.map((i) => gross[i])
          )
    rest.forEach((i, k) => (excl[i] = parts[k]))
  }
  return sorted.map((l, i) => ({
    line_id: l.line_id,
    gross_minor: String(gross[i]),
    excl_vat_minor: String(excl[i]),
    vat_minor: String(gross[i] - excl[i]),
  }))
}
