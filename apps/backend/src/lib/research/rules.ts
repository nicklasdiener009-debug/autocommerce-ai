import { z } from "@medusajs/framework/zod"

/**
 * research-v1 rule set (product-lifecycle.md section 5.2, decision D-028).
 * Every weight, band and threshold here is a CEO default the owner may
 * change. A changed rule set must carry a new version (for example
 * `research-v2`): scores keep the version they were computed with, so
 * history stays explainable. Pure data, no I/O.
 */

export const RESEARCH_RULES_VERSION = "research-v1"

export const COMPONENT_IDS = [
  "data_quality",
  "supplier_reliability",
  "stock_availability",
  "cost_stability",
  "gross_margin",
] as const
export type ComponentId = (typeof COMPONENT_IDS)[number]

/** Basis points: 10000 = 100 %. */
export const BP = 10000

export type ResearchRules = {
  version: string
  /** Basis points per component; the sum is exactly 10000. */
  weights: Record<ComponentId, number>
  /** Value of each supplier stock state (fresh observations only). */
  stock_values: {
    in_stock: number
    backordered: number
    preorder: number
    out_of_stock: number
    discontinued: number
  }
  /** Cost stability loses this many points per open cost alert. */
  cost_alert_penalty: number
  /** Supplier reliability looks at this many latest finished runs. */
  reliability_window_runs: number
  confidence: {
    /** `high` when the missing weight is at most this (bp). */
    high_max_missing: number
    /** `medium` when the missing weight is at most this (bp), else `low`. */
    medium_max_missing: number
  }
  disqualify: {
    /** Stored quality score (0..100) below this disqualifies. */
    quality_below: number
    /** The last N finished runs all `failed` disqualifies. */
    failed_runs_in_a_row: number
  }
}

/** D-028 defaults. */
export const RESEARCH_V1: ResearchRules = Object.freeze({
  version: RESEARCH_RULES_VERSION,
  weights: Object.freeze({
    data_quality: 2500,
    supplier_reliability: 2000,
    stock_availability: 1500,
    cost_stability: 1000,
    gross_margin: 3000,
  }),
  stock_values: Object.freeze({
    in_stock: 10000,
    backordered: 3000,
    preorder: 3000,
    out_of_stock: 0,
    discontinued: 0,
  }),
  cost_alert_penalty: 2500,
  reliability_window_runs: 30,
  confidence: Object.freeze({
    high_max_missing: 1000,
    medium_max_missing: 3000,
  }),
  disqualify: Object.freeze({ quality_below: 40, failed_runs_in_a_row: 5 }),
}) as ResearchRules

const bp = z.int().min(0).max(BP)

export const rulesSchema = z
  .strictObject({
    version: z.string().regex(/^research-v[0-9]{1,4}(\.[a-z0-9-]{1,32})?$/),
    weights: z.strictObject({
      data_quality: bp,
      supplier_reliability: bp,
      stock_availability: bp,
      cost_stability: bp,
      gross_margin: bp,
    }),
    stock_values: z.strictObject({
      in_stock: bp,
      backordered: bp,
      preorder: bp,
      out_of_stock: bp,
      discontinued: bp,
    }),
    cost_alert_penalty: bp,
    reliability_window_runs: z.int().min(1).max(1000),
    confidence: z.strictObject({
      high_max_missing: bp,
      medium_max_missing: bp,
    }),
    disqualify: z.strictObject({
      quality_below: z.int().min(0).max(100),
      failed_runs_in_a_row: z.int().min(1).max(1000),
    }),
  })
  .refine((r) => Object.values(r.weights).reduce((a, b) => a + b, 0) === BP, {
    message: "weights must sum to 10000 basis points",
  })
  .refine(
    (r) => r.confidence.high_max_missing <= r.confidence.medium_max_missing,
    { message: "confidence bands must be ordered" }
  )

export class ResearchRulesError extends Error {
  readonly code = "invalid_research_rules"
  constructor(message: string) {
    super(message)
    this.name = "ResearchRulesError"
  }
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x).sort(([a], [b]) => a.localeCompare(b))
        )
      : x
  )

/**
 * Validates a rule set. A set that differs from the D-028 defaults may not
 * call itself `research-v1` (owner changes create a new version).
 */
export function parseRules(input: unknown): ResearchRules {
  const r = rulesSchema.safeParse(input)
  if (!r.success) {
    const i = r.error.issues[0]
    throw new ResearchRulesError(`${i.path.join(".") || "rules"}: ${i.message}`)
  }
  if (
    r.data.version === RESEARCH_RULES_VERSION &&
    stable(r.data) !== stable(RESEARCH_V1)
  ) {
    throw new ResearchRulesError(
      "a changed rule set needs a new version (not research-v1)"
    )
  }
  return r.data
}

/**
 * Rule set from the environment: `RESEARCH_RULES_JSON` (optional, a full
 * rule set as JSON) or the D-028 defaults. Invalid JSON is an error, never a
 * silent fallback.
 */
export function rulesFromEnv(
  env: NodeJS.ProcessEnv = process.env
): ResearchRules {
  const raw = env.RESEARCH_RULES_JSON?.trim()
  if (!raw) return RESEARCH_V1
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ResearchRulesError("RESEARCH_RULES_JSON is not valid JSON")
  }
  return parseRules(parsed)
}
