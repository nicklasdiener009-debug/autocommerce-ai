import {
  FINDING_CODES,
  type Finding,
  type FindingCode,
  type Freshness,
  type FreshnessInputs,
  type ProductStoreInput,
  type Severity,
} from "./types"

/**
 * Pure monitoring rules (product-lifecycle.md section 7.2). No database, no
 * network, no clock: the caller passes `now`. Input order never changes the
 * result.
 */

export const SEVERITY: Record<FindingCode, Severity> = {
  store_misconfigured: "high",
  store_price_missing: "high",
  validation_expired: "medium",
  stock_stale: "medium",
  cost_stale: "medium",
}

const uniqSorted = <T extends string>(xs: readonly T[]): T[] =>
  [...new Set(xs)].sort()

const finding = (
  code: FindingCode,
  p: Pick<ProductStoreInput, "store_id" | "product_id">,
  extra: Partial<
    Pick<Finding, "link_id" | "variant_ids" | "markets" | "reasons">
  >
): Finding => ({
  code,
  severity: SEVERITY[code],
  store_id: p.store_id,
  product_id: p.product_id,
  link_id: extra.link_id ?? null,
  variant_ids: uniqSorted(extra.variant_ids ?? []),
  markets: uniqSorted(extra.markets ?? []),
  reasons: uniqSorted(extra.reasons ?? []),
})

/** Findings for one product in one store; none unless it is live there. */
export function productStoreFindings(p: ProductStoreInput): Finding[] {
  if (!p.published || !p.linked) return []
  const out: Finding[] = []

  if (p.setup_problems === null)
    out.push(finding("store_misconfigured", p, { reasons: ["setup_unknown"] }))
  else if (p.setup_problems.length)
    out.push(finding("store_misconfigured", p, { reasons: p.setup_problems }))

  // A store never sells at the general price: every variant needs a store
  // price for every market of the store (section 7.2, D-032 item 2).
  const priced = new Set(
    p.prices.map((r) => `${r.variant_id}\u0000${r.market}`)
  )
  const missingVariants: string[] = []
  const missingMarkets: ProductStoreInput["markets"] = []
  for (const v of p.variant_ids)
    for (const m of p.markets)
      if (!priced.has(`${v}\u0000${m}`)) {
        missingVariants.push(v)
        missingMarkets.push(m)
      }
  if (p.variant_ids.length === 0)
    out.push(finding("store_price_missing", p, { reasons: ["no_variants"] }))
  else if (missingVariants.length)
    out.push(
      finding("store_price_missing", p, {
        variant_ids: missingVariants,
        markets: missingMarkets,
        reasons: ["store_price_missing"],
      })
    )

  if (p.links.length === 0)
    out.push(finding("validation_expired", p, { reasons: ["link_missing"] }))
  for (const l of p.links) {
    if (l.eligible !== true)
      out.push(
        finding("validation_expired", p, {
          link_id: l.link_id,
          reasons:
            l.eligible === null
              ? ["eligibility_unknown"]
              : l.reasons.length
                ? l.reasons
                : ["not_eligible"],
        })
      )
    if (l.stock !== "fresh")
      out.push(
        finding("stock_stale", p, {
          link_id: l.link_id,
          reasons: [`stock_${l.stock}`],
        })
      )
    if (l.cost !== "fresh")
      out.push(
        finding("cost_stale", p, {
          link_id: l.link_id,
          reasons: [`cost_${l.cost}`],
        })
      )
  }
  return out
}

const codeRank = (c: FindingCode) => FINDING_CODES.indexOf(c)
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** A total order, so the report is the same for any input order. */
export function compareFindings(a: Finding, b: Finding): number {
  return (
    cmp(a.store_id, b.store_id) ||
    cmp(a.product_id, b.product_id) ||
    codeRank(a.code) - codeRank(b.code) ||
    cmp(a.link_id ?? "", b.link_id ?? "") ||
    cmp(JSON.stringify(a), JSON.stringify(b))
  )
}

/** Every finding, de-duplicated and sorted. */
export function monitor(inputs: readonly ProductStoreInput[]): Finding[] {
  const seen = new Map<string, Finding>()
  for (const p of inputs)
    for (const f of productStoreFindings(p)) seen.set(JSON.stringify(f), f)
  return [...seen.values()].sort(compareFindings)
}

const age = (at: string | null, now: number): number | null => {
  if (at === null) return null
  const t = Date.parse(at)
  return Number.isFinite(t) && t <= now ? now - t : null
}

const worst = (xs: Freshness[]): Freshness =>
  xs.length === 0
    ? "unknown"
    : xs.includes("stale")
      ? "stale"
      : xs.includes("unknown")
        ? "unknown"
        : "fresh"

/**
 * Stock and cost freshness of a link over all its supplier variants, with
 * the supplier's maximum ages (the same limits validation uses). Any stale
 * variant makes the link stale; otherwise any unknown one makes it unknown.
 */
export function freshnessOf(i: FreshnessInputs): {
  stock: Freshness
  cost: Freshness
} {
  const now = Date.parse(i.now)
  if (!Number.isFinite(now)) return { stock: "unknown", cost: "unknown" }
  const stockMax = i.supplier.stock_max_age_minutes * 60000
  const costMax = i.supplier.cost_max_age_minutes * 60000

  const stock = i.supplier_variants.map((v): Freshness => {
    if (v.stock_stale === true) return "stale"
    if (v.stock_state === null || v.stock_state === "unknown") return "unknown"
    const a = age(v.stock_observed_at, now)
    if (a === null || v.stock_stale === null || !(stockMax >= 0))
      return "unknown"
    return a > stockMax ? "stale" : "fresh"
  })
  const cost = i.supplier_variants.map((v): Freshness => {
    if (v.cost_status === "stale") return "stale"
    if (v.cost_status !== "valid") return "unknown"
    const a = age(v.cost_observed_at, now)
    if (a === null || !(costMax >= 0)) return "unknown"
    return a > costMax ? "stale" : "fresh"
  })
  return { stock: worst(stock), cost: worst(cost) }
}
