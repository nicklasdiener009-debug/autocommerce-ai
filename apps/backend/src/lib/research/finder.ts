import type { CandidateRow, ScoreRow } from "./ports"

/**
 * One row of the product finder (admin page): a research candidate with its
 * latest stored score and the supplier cost, selling price and margin that
 * score was computed from. Pure and read-only: nothing is recomputed, so the
 * row always matches the stored score (research-v1, margin-v1). Amounts are
 * integer EUR cents as strings; anything the score could not use is null.
 */
export type FinderRow = {
  candidate_id: string
  link_id: string
  product_id: string
  /** Product title for display; set by the route (null: unknown). */
  title: string | null
  supplier_id: string
  status: CandidateRow["status"]
  lifecycle_state: number | null
  score: {
    total: number
    confidence: string
    computed_at: string
    disqualifiers: string[]
  } | null
  cost_minor: { min: string; max: string } | null
  price_minor: { min: string; max: string } | null
  /** Lowest variant gross margin in basis points (margin-v1), or null. */
  margin_bp: number | null
  margin_note: string | null
}

const INT = /^[0-9]{1,15}$/
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {}

function range(values: string[]): { min: string; max: string } | null {
  if (!values.length) return null
  const big = values.map((v) => BigInt(v))
  const min = big.reduce((a, b) => (b < a ? b : a))
  const max = big.reduce((a, b) => (b > a ? b : a))
  return { min: min.toString(), max: max.toString() }
}

export function finderRow(
  c: CandidateRow,
  s: ScoreRow | null,
  lifecycleState: number | null
): FinderRow {
  const offers = asArray(rec(s?.inputs).offers).map(rec)
  const prices = asArray(rec(s?.inputs).prices).map(rec)
  const costs: string[] = []
  const priceVals: string[] = []
  for (const o of offers) {
    const cost = rec(o.cost)
    if (
      cost.currency === "EUR" &&
      typeof cost.amount_minor === "string" &&
      INT.test(cost.amount_minor)
    ) {
      costs.push(cost.amount_minor)
      const p = prices.find(
        (x) =>
          x.variant_id === o.variant_id &&
          x.currency === "EUR" &&
          typeof x.amount_minor === "string" &&
          INT.test(x.amount_minor)
      )
      if (p) priceVals.push(p.amount_minor as string)
    }
  }
  const margin = asArray(s?.components)
    .map(rec)
    .find((x) => x.id === "gross_margin")
  const bp = typeof margin?.value === "number" ? margin.value : null
  return {
    candidate_id: c.id,
    link_id: c.link_id,
    product_id: c.product_id,
    title: null,
    supplier_id: c.supplier_id,
    status: c.status,
    lifecycle_state: lifecycleState,
    score: s
      ? {
          total: s.total,
          confidence: s.confidence,
          computed_at: s.computed_at,
          disqualifiers: asArray(s.disqualifiers)
            .map((d) => String(rec(d).code ?? ""))
            .filter(Boolean),
        }
      : null,
    cost_minor: range(costs),
    price_minor: range(priceVals),
    margin_bp: bp,
    margin_note:
      bp === null && typeof margin?.reason === "string"
        ? margin.reason.slice(0, 120)
        : null,
  }
}
