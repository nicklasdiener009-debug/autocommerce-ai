/**
 * Invoice arithmetic in integer minor units (AG-009-10). Prices are VAT
 * inclusive (D-021): a gross amount per VAT rate is split into net and VAT by
 * rounding the net half up, so net + vat === gross exactly. No floats leave
 * this file: rates are basis points (21 % = 2100).
 */

import { toCents, toDecimalString } from "../../modules/stripe-checkout/money"

export type InvoiceLine = {
  description: string
  quantity: number
  /** Gross unit price, minor units. */
  unit_gross_minor: number
  /** Gross line total, minor units (may be negative on a credit note). */
  gross_minor: number
  /** VAT rate in basis points. */
  rate_bp: number
  kind: "item" | "shipping" | "credit"
  /** Medusa order line id (items only), to match returned lines. */
  order_line_id?: string
}

export type VatGroup = {
  rate_bp: number
  net_minor: number
  vat_minor: number
  gross_minor: number
}

export function assertInt(n: unknown, what: string): number {
  if (typeof n !== "number" || !Number.isSafeInteger(n)) {
    throw new Error(`invoice: ${what} is not an integer (minor units)`)
  }
  return n
}

/** Minor-unit exponent per supported currency (EUR only, D-014). */
const EXPONENT: Record<string, number> = { EUR: 2 }

export function exponentOf(currency: string): number {
  const e = EXPONENT[String(currency).toUpperCase()]
  if (e === undefined) {
    throw new Error(`invoice: currency ${currency} is not supported`)
  }
  return e
}

/**
 * Decimal major units (Medusa order fields) to integer minor units, half up
 * (away from zero) on the decimal digits, exactly as checkout and refunds
 * count the captured money (stripe-checkout/money.ts toCents). B122-05: the
 * earlier `Math.round(n * 100)` rounded ties in binary floating point, so
 * 1.005 became 100 and -1.005 became -100 (not 101 / -101), and an invoice
 * could then differ by a cent from the captured amount a refund is checked
 * against.
 */
export function toMinor(major: unknown, currency = "EUR"): number {
  if (exponentOf(currency) !== 2)
    throw new Error(`invoice: currency ${currency} is not supported`)
  if (major === null || major === undefined || major === "")
    throw new Error("invoice: amount is not a number")
  try {
    return toCents(major as never)
  } catch {
    throw new Error("invoice: amount is not a number")
  }
}

/**
 * B137-06: line amounts (decimal major units, possibly with a fraction of a
 * cent after a promotion is spread over the lines) to whole cents that add
 * up exactly to `total_minor` (the amount charged). Each line is floored to
 * the cent and the missing cents go to the largest remainders (ties: first
 * line), so no line moves by a cent or more. Whole-cent lines are returned
 * unchanged. Throws when the lines cannot reach the total (more than one
 * cent per line apart): the caller refuses with totals_mismatch.
 */
export function centsToTotal(
  amounts: unknown[],
  total_minor: number
): number[] {
  const SCALE = 1_000_000n // micro-units of a cent
  // B144-01: decimal digits, not float toFixed; 8 places (micro-cents),
  // the 9th rounds half up so BigNumber noise below 1e-8 disappears.
  const exact = amounts.map((a) => {
    const m = DECIMAL_RE.exec(decimalOf(a))
    if (!m) throw new Error("invoice: amount is not a number")
    const [, sign, i, f = ""] = m
    const nine = (f + "000000000").slice(0, 9)
    let v =
      BigInt(i) * 100n * SCALE +
      BigInt(nine.slice(0, 8)) +
      (Number(nine[8]) >= 5 ? 1n : 0n)
    if (sign === "-") v = -v
    return v
  })
  const floor = exact.map((v) =>
    v >= 0n ? v / SCALE : -((-v + SCALE - 1n) / SCALE)
  )
  const cents = floor.map((v) => Number(v))
  let missing = total_minor - cents.reduce((a, b) => a + b, 0)
  if (missing < 0 || missing > amounts.length)
    throw new Error("invoice: lines do not reach the total")
  const order = exact
    .map((v, i) => ({ i, r: v - floor[i] * SCALE }))
    .filter((x) => x.r > 0n)
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1))
  for (const { i } of order) {
    if (missing === 0) break
    cents[i] += 1
    missing -= 1
  }
  if (missing !== 0) throw new Error("invoice: lines do not reach the total")
  return cents
}

const DECIMAL_RE = /^(-?)(\d+)(?:\.(\d+))?$/

/** Exact decimal string of an amount-like value, or "" when it is not one. */
function decimalOf(v: unknown): string {
  if (v === null || v === undefined || v === "") return ""
  if (typeof v === "object" && !("value" in v) && !("raw" in v)) {
    const numeric = (v as { numeric?: unknown }).numeric
    if (typeof numeric !== "number") return ""
    v = numeric
  }
  try {
    return toDecimalString(v as never)
  } catch {
    return ""
  }
}

/**
 * Percent from Medusa tax lines (e.g. 21 or 19.5) to basis points, half up
 * on the decimal digits (toCents: percent x 100). B144-01: was
 * Math.round(n * 100), which rounds 1.005 % to 100 bp in binary floats.
 */
export function rateToBp(percent: unknown): number {
  const s = decimalOf(percent)
  let bp: number
  try {
    if (!DECIMAL_RE.test(s)) throw new Error()
    bp = toCents(s)
  } catch {
    throw new Error("invoice: invalid VAT rate")
  }
  if (bp < 0 || bp > 10000 || s.startsWith("-")) {
    throw new Error("invoice: invalid VAT rate")
  }
  return bp
}

/**
 * Integer a / b (b > 0) rounded half up, away from zero, in exact integer
 * arithmetic (B144-01: replaces Math.round of a float quotient).
 */
export function divHalfUp(a: number, b: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || b <= 0) {
    throw new Error("invoice: divHalfUp needs integers and b > 0")
  }
  const A = BigInt(Math.abs(a))
  const B = BigInt(b)
  const q = (2n * A + B) / (2n * B)
  return Number(a < 0 ? -q : q)
}

/** A line quantity: a positive whole number (number, string or Medusa BigNumber). */
export function toQuantity(v: unknown): number {
  const m = DECIMAL_RE.exec(decimalOf(v))
  const n = m && !m[1] && !(m[3] ?? "").replace(/0+$/, "") ? Number(m[2]) : NaN
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error("invoice: invalid quantity")
  }
  return n
}

/** Splits a gross amount (may be negative) into net and VAT. */
export function splitGross(
  gross_minor: number,
  rate_bp: number
): { net_minor: number; vat_minor: number } {
  assertInt(gross_minor, "gross")
  const sign = gross_minor < 0 ? -1 : 1
  const g = Math.abs(gross_minor)
  // net = round(g * 10000 / (10000 + rate)), half up, in integers.
  const den = 10000 + rate_bp
  const net = Math.floor((g * 10000 * 2 + den) / (den * 2))
  return { net_minor: sign * net, vat_minor: sign * (g - net) }
}

/** Groups gross amounts by rate and splits each group once (no per-line drift). */
export function groupByRate(lines: InvoiceLine[]): VatGroup[] {
  const sums = new Map<number, number>()
  for (const l of lines) {
    sums.set(
      l.rate_bp,
      (sums.get(l.rate_bp) ?? 0) + assertInt(l.gross_minor, "line")
    )
  }
  return [...sums.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([rate_bp, gross_minor]) => ({
      rate_bp,
      gross_minor,
      ...splitGross(gross_minor, rate_bp),
    }))
}

export function totalsOf(groups: VatGroup[]) {
  return groups.reduce(
    (t, g) => ({
      net_minor: t.net_minor + g.net_minor,
      vat_minor: t.vat_minor + g.vat_minor,
      gross_minor: t.gross_minor + g.gross_minor,
    }),
    { net_minor: 0, vat_minor: 0, gross_minor: 0 }
  )
}

/**
 * Spreads `amount` over capacities in proportion to them (largest
 * remainder); no share exceeds its capacity. Needs amount <= sum(capacity).
 */
export function spread(capacity: number[], amount: number): number[] {
  const total = capacity.reduce((s, c) => s + c, 0)
  if (amount < 0 || amount > total) {
    throw new Error("invoice: amount outside the remaining capacity")
  }
  if (total === 0) return capacity.map(() => 0)
  const parts = capacity.map((c, i) => ({
    i,
    share: Math.floor((c * amount) / total),
    rem: (c * amount) % total,
  }))
  let left = amount - parts.reduce((s, p) => s + p.share, 0)
  const order = [...parts].sort(
    (a, b) =>
      b.rem - a.rem ||
      capacity[b.i] - b.share - (capacity[a.i] - a.share) ||
      a.i - b.i
  )
  for (const p of order) {
    if (left <= 0) break
    if (p.share < capacity[p.i]) {
      p.share += 1
      left -= 1
    }
  }
  return parts.map((p) => p.share)
}

/**
 * Splits a refund (gross, positive) over the invoice's REMAINING rate groups
 * (original minus earlier credit notes). `preferred` is the gross value of
 * the returned lines per rate: those rates are credited first, each capped at
 * its remainder; what is left over (shipping, goodwill) is spread over what
 * remains. No group is ever credited above its own remainder.
 */
export function allocateRefund(
  remaining: VatGroup[],
  refund_minor: number,
  preferred: { rate_bp: number; gross_minor: number }[] = []
): VatGroup[] {
  assertInt(refund_minor, "refund")
  const cap = remaining.map((g) => g.gross_minor)
  const total = cap.reduce((s, c) => s + c, 0)
  if (refund_minor <= 0 || refund_minor > total) {
    throw new Error("invoice: refund amount outside the invoice total")
  }
  const want = remaining.map((g) =>
    Math.min(
      g.gross_minor,
      preferred
        .filter((p) => p.rate_bp === g.rate_bp)
        .reduce((s, p) => s + p.gross_minor, 0)
    )
  )
  const wantTotal = want.reduce((s, c) => s + c, 0)
  // Returned lines worth more than the refund: scale them down to it.
  const first = spread(want, Math.min(refund_minor, wantTotal))
  const left = refund_minor - first.reduce((s, c) => s + c, 0)
  const second = spread(
    cap.map((c, i) => c - first[i]),
    left
  )
  return remaining.map((g, i) => {
    const gross = first[i] + second[i]
    return {
      rate_bp: g.rate_bp,
      gross_minor: gross,
      ...creditSplit(g, gross),
    }
  })
}

/**
 * Net/VAT of a credit of `gross` against a group's remainder `g` (B111-09).
 * The VAT credited is what makes the group's remaining VAT equal the VAT of
 * its remaining gross: vat(R) - vat(R - gross). Splitting each partial credit
 * on its own let rounding drift add up, so partial credits could take more
 * net (or VAT) than the invoice had for that rate. This way the credit notes
 * of a rate never exceed the invoice, each is within 1 cent of the VAT of its
 * own gross, and the whole remainder takes the exact remaining VAT. The clamp
 * keeps a remainder left inconsistent by older credit notes within bounds.
 */
export function creditSplit(
  g: VatGroup,
  gross: number
): { net_minor: number; vat_minor: number } {
  if (gross === g.gross_minor) {
    return { net_minor: g.net_minor, vat_minor: g.vat_minor }
  }
  const after = g.gross_minor - gross
  const ideal = g.vat_minor - splitGross(after, g.rate_bp).vat_minor
  // Bounds: 0 <= vat <= min(gross, remaining VAT); net <= remaining net.
  const lo = Math.max(0, g.vat_minor - after)
  const hi = Math.min(gross, g.vat_minor)
  const vat = Math.min(hi, Math.max(lo, ideal))
  return { net_minor: gross - vat, vat_minor: vat }
}
