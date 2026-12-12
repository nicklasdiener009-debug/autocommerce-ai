/**
 * Invoice arithmetic in integer minor units (AG-009-10). Prices are VAT
 * inclusive (D-021): a gross amount per VAT rate is split into net and VAT by
 * rounding the net half up, so net + vat === gross exactly. No floats leave
 * this file: rates are basis points (21 % = 2100).
 */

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

/** Decimal major units (Medusa order fields) to integer minor units. */
export function toMinor(major: unknown): number {
  const n = Number(major)
  if (!Number.isFinite(n)) throw new Error("invoice: amount is not a number")
  return Math.round(n * 100)
}

/** Percent from Medusa tax lines (e.g. 21 or 19.5) to basis points. */
export function rateToBp(percent: unknown): number {
  const n = Number(percent)
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new Error("invoice: invalid VAT rate")
  }
  return Math.round(n * 100)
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
    sums.set(l.rate_bp, (sums.get(l.rate_bp) ?? 0) + assertInt(l.gross_minor, "line"))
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
 * Spreads a refund (gross, positive) over the invoice's rate groups in
 * proportion to their gross, largest remainder, so the parts add up exactly.
 * A refund of the whole invoice returns every group unchanged.
 */
export function allocateRefund(
  groups: VatGroup[],
  refund_minor: number
): VatGroup[] {
  assertInt(refund_minor, "refund")
  const total = groups.reduce((s, g) => s + g.gross_minor, 0)
  if (refund_minor <= 0 || refund_minor > total) {
    throw new Error("invoice: refund amount outside the invoice total")
  }
  const parts = groups.map((g, i) => {
    const exact = g.gross_minor * refund_minor
    return {
      i,
      floor: Math.floor(exact / total),
      rem: exact % total,
    }
  })
  let left = refund_minor - parts.reduce((s, p) => s + p.floor, 0)
  const order = [...parts].sort((a, b) => b.rem - a.rem || a.i - b.i)
  for (const p of order) {
    if (left <= 0) break
    p.floor += 1
    left -= 1
  }
  return groups.map((g, i) => {
    const gross = parts[i].floor
    return { rate_bp: g.rate_bp, gross_minor: gross, ...splitGross(gross, g.rate_bp) }
  })
}
