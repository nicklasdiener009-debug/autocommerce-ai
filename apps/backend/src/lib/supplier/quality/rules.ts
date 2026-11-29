import type { StockState } from "../contract"

/**
 * Product data quality score (supplier-pipeline.md section 12). Pure and
 * deterministic: fixed, versioned rules, each with a weight and a
 * pass / partial / fail / no_data result and a reason. Rules without data
 * are left out and their weight is redistributed (and shown). The score says
 * nothing about profitability or demand and never changes the catalogue.
 */

export const QUALITY_RULES_VERSION = "q1.2026-11-27"

export type RuleResult = "pass" | "partial" | "fail" | "no_data"

export type QualityComponent = {
  rule: RuleId
  weight: number
  /** Weight after redistributing no_data rules (0 for no_data). */
  effective_weight: number
  result: RuleResult
  points: number
  reason: string
}

export type QualityScore = {
  score: number | null
  rules_version: string
  components: QualityComponent[]
}

export type QualityInput = {
  variants: {
    external_variant_id: string
    sku?: string | null
    gtin?: string | null
    /** Identifiers that failed validation (kept for research). */
    raw_identifiers?: Record<string, string> | null
  }[]
  /** Latest quarantine codes of the link (null or empty: none). */
  quarantine?: string[] | null
  offers: {
    external_variant_id: string
    stock_state?: StockState | null
    stock_observed_at?: string | null
    stock_stale?: boolean | null
    cost_status?: "valid" | "invalid" | "missing" | "stale" | null
    cost_currency?: string | null
    cost_observed_at?: string | null
  }[]
  /** null: the product has no Medusa product yet. */
  content: {
    de: { title?: string | null; description?: string | null }
    nl: { title?: string | null; description?: string | null }
    images: number
  } | null
  /** null: unknown (no attribute data on the link). */
  attributes: number | null
  supplier_currencies: string[]
  /** From reliability metrics; null = no data. */
  supplier_success_rate: number | null
  stock_max_age_minutes: number
  cost_max_age_minutes: number
  now: Date
}

export const RULES = {
  identifiers: 12,
  variants: 10,
  cost: 12,
  currency: 6,
  stock: 12,
  images: 8,
  description: 10,
  attributes: 8,
  content_de: 8,
  content_nl: 6,
  supplier_reliability: 8,
} as const
export type RuleId = keyof typeof RULES

export const SKU_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,63}$/i
const CURRENCY = /^[A-Z]{3}$/
const DESCRIPTION_GOOD = 200
const DESCRIPTION_MIN = 50

type Eval = { result: RuleResult; reason: string }

const share = (ok: number, total: number, what: string): Eval =>
  total === 0
    ? { result: "fail", reason: `no ${what}` }
    : ok === total
      ? { result: "pass", reason: `${ok}/${total} ${what}` }
      : ok > 0
        ? { result: "partial", reason: `${ok}/${total} ${what}` }
        : { result: "fail", reason: `0/${total} ${what}` }

const plainLength = (s?: string | null) =>
  (s ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim().length

const fresh = (at: string | null | undefined, maxMin: number, now: Date) =>
  !!at && now.getTime() - new Date(at).getTime() <= maxMin * 60000

function evaluate(rule: RuleId, q: QualityInput): Eval {
  const offerOf = new Map(q.offers.map((o) => [o.external_variant_id, o]))
  const offers = q.variants.map((v) => offerOf.get(v.external_variant_id))
  switch (rule) {
    case "identifiers":
      return share(
        q.variants.filter(
          (v) => !!v.sku && SKU_PATTERN.test(v.sku) && !v.raw_identifiers?.gtin
        ).length,
        q.variants.length,
        "variants with a valid SKU and no invalid GTIN"
      )
    case "variants":
      if (!q.variants.length) return { result: "fail", reason: "no variants" }
      return q.quarantine?.length
        ? {
            result: "partial",
            reason: `quarantined: ${q.quarantine.slice(0, 5).join(",")}`,
          }
        : { result: "pass", reason: `${q.variants.length} valid variants` }
    case "cost": {
      if (!q.offers.length)
        return { result: "fail", reason: "no supplier cost observed" }
      return share(
        offers.filter(
          (o) =>
            o?.cost_status === "valid" &&
            fresh(o.cost_observed_at, q.cost_max_age_minutes, q.now)
        ).length,
        q.variants.length,
        "variants with a valid, fresh cost"
      )
    }
    case "currency": {
      const cs = offers.map((o) => o?.cost_currency).filter(Boolean) as string[]
      if (!cs.length) return { result: "no_data", reason: "no cost currency" }
      const bad = cs.filter(
        (c) => !CURRENCY.test(c) || !q.supplier_currencies.includes(c)
      )
      return bad.length
        ? {
            result: "fail",
            reason: `unexpected currency ${bad[0].slice(0, 3)}`,
          }
        : { result: "pass", reason: "currencies match the supplier" }
    }
    case "stock":
      if (!q.offers.length)
        return { result: "fail", reason: "no stock observed" }
      return share(
        offers.filter(
          (o) =>
            !!o?.stock_state &&
            o.stock_state !== "unknown" &&
            !o.stock_stale &&
            fresh(o.stock_observed_at, q.stock_max_age_minutes, q.now)
        ).length,
        q.variants.length,
        "variants with known, fresh stock"
      )
    case "images":
      if (!q.content)
        return { result: "no_data", reason: "no catalogue product yet" }
      return q.content.images > 0
        ? { result: "pass", reason: `${q.content.images} images` }
        : { result: "fail", reason: "no image" }
    case "description": {
      if (!q.content)
        return { result: "no_data", reason: "no catalogue product yet" }
      const n = plainLength(q.content.de.description)
      return n >= DESCRIPTION_GOOD
        ? { result: "pass", reason: `${n} characters` }
        : n >= DESCRIPTION_MIN
          ? {
              result: "partial",
              reason: `${n} characters (aim ${DESCRIPTION_GOOD})`,
            }
          : { result: "fail", reason: `${n} characters` }
    }
    case "attributes":
      if (q.attributes === null)
        return { result: "no_data", reason: "no attribute data" }
      return q.attributes >= 3
        ? { result: "pass", reason: `${q.attributes} attributes` }
        : q.attributes > 0
          ? { result: "partial", reason: `${q.attributes} attributes (aim 3)` }
          : { result: "fail", reason: "no attributes" }
    case "content_de":
      if (!q.content)
        return { result: "no_data", reason: "no catalogue product yet" }
      return q.content.de.title?.trim()
        ? { result: "pass", reason: "German title present" }
        : { result: "fail", reason: "no German title" }
    case "content_nl": {
      if (!q.content)
        return { result: "no_data", reason: "no catalogue product yet" }
      const t = !!q.content.nl.title?.trim()
      const d = plainLength(q.content.nl.description) > 0
      return t && d
        ? { result: "pass", reason: "Dutch title and description" }
        : t
          ? { result: "partial", reason: "Dutch title only" }
          : { result: "fail", reason: "no Dutch content" }
    }
    case "supplier_reliability": {
      const r = q.supplier_success_rate
      if (r === null)
        return { result: "no_data", reason: "no runs in the window" }
      const pct = `${Math.round(r * 100)}% successful runs`
      return r >= 0.95
        ? { result: "pass", reason: pct }
        : r >= 0.8
          ? { result: "partial", reason: pct }
          : { result: "fail", reason: pct }
    }
  }
}

const FACTOR: Record<RuleResult, number> = {
  pass: 1,
  partial: 0.5,
  fail: 0,
  no_data: 0,
}

export function scoreProduct(q: QualityInput): QualityScore {
  const evals = (Object.keys(RULES) as RuleId[]).map((rule) => ({
    rule,
    weight: RULES[rule],
    ...evaluate(rule, q),
  }))
  const withData = evals.filter((e) => e.result !== "no_data")
  const total = withData.reduce((n, e) => n + e.weight, 0)
  const components: QualityComponent[] = evals.map((e) => {
    const effective =
      e.result === "no_data" || !total ? 0 : (e.weight * 100) / total
    return {
      rule: e.rule,
      weight: e.weight,
      effective_weight: Math.round(effective * 100) / 100,
      result: e.result,
      points: Math.round(effective * FACTOR[e.result] * 100) / 100,
      reason: e.reason,
    }
  })
  const earned = withData.reduce((n, e) => n + e.weight * FACTOR[e.result], 0)
  return {
    score: total ? Math.round((earned * 100) / total) : null,
    rules_version: QUALITY_RULES_VERSION,
    components,
  }
}
