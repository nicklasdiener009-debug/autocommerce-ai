import { createHash } from "node:crypto"
import { z } from "@medusajs/framework/zod"
import { isRateFresh, type ExchangeRate } from "../../lib/currency/rates"
import { exchangeRateSchema } from "../../lib/currency/rates"
import {
  costModelSchema,
  evaluateCostModel,
  type CostModel,
} from "../../lib/pricing/cost-model"
import { ratioBp, subMinor } from "../../lib/pricing/int"
import {
  priceEvidenceSchema,
  recommendPrice,
  type PriceEvidence,
  type PriceRecommendation,
} from "../../lib/pricing/recommend"
import {
  pricingRuleSetSchema,
  type PricingRuleSet,
} from "../../lib/pricing/rules"

/**
 * Pure rules of the pricing module (commerce-operations.md 7.3, DRAFT;
 * brief AG-012-02). Formulas come from `src/lib/pricing` unchanged: the
 * contribution margin of any price is `recommendPrice(...).current_margin_bp`
 * evaluated at that price.
 */

export const PRICE_APPLY_ACTION = "price.apply"
export const PRICING_RULES_VERSION = "pricing-proposals-v1"

export const PROPOSAL_STATUSES = [
  "proposed",
  "applying",
  "applied",
  "rejected",
  "stale",
] as const
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number]

export const PROPOSAL_SOURCES = ["recommendation", "admin", "rollback"] as const
export type ProposalSource = (typeof PROPOSAL_SOURCES)[number]

export const VERIFICATIONS = ["verified", "mismatch"] as const
export type Verification = (typeof VERIFICATIONS)[number]

export const ALERT_KINDS = [
  "margin_below_minimum",
  "cost_data_missing",
  "exchange_rate_stale",
  "refund_rate_high",
  "shipping_cost_changed",
] as const
export type AlertKind = (typeof ALERT_KINDS)[number]
/**
 * FINAL-03 (lead DEC: missing cost = breach): an open alert of one of these
 * kinds holds the variant in its store. It cannot be added to a cart, a line
 * cannot be raised and checkout cannot start until the alert run resolves
 * the alert (a compliant price or fresh cost data). The exception stays open
 * for ops. A stale exchange rate warns only.
 */
export const HOLD_ALERT_KINDS: readonly AlertKind[] = [
  "margin_below_minimum",
  "cost_data_missing",
]
/**
 * Store-level alerts (refund rate, shipping cost) have no variant. They use
 * this fixed id as `variant_id`, so they never match a real variant and hold
 * nothing: they recommend an action only (PROMPT-012 item 60).
 */
export const STORE_LEVEL_VARIANT = "_store"
/** Open refund-rate alert from this share of orders refunded (basis points) ... */
export const REFUND_RATE_ALERT_BP = 1500
/** ... measured over at least this many orders in the window. */
export const REFUND_RATE_MIN_ORDERS = 20
export const ALERT_WINDOW_DAYS = 30
/**
 * IR-W2-273 L3: refunds arrive 14-30+ days after the order, so the refund
 * rate counts orders created in `[now - lag - window, now - lag)` (orders 15
 * to 45 days old); the newest orders would otherwise read as not refunded.
 */
export const REFUND_LAG_DAYS = 15
/** Shipping cost alert: mean per line moved by this much (basis points) between windows ... */
export const SHIPPING_CHANGE_ALERT_BP = 1500
/** ... with at least this many measured lines in each window. */
export const SHIPPING_MIN_SAMPLES = 5

export const ALERT_SEVERITIES = ["low", "medium", "high"] as const
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number]
export const ALERT_STATUSES = ["open", "resolved"] as const

export const OBSERVATION_KINDS = ["live", "simulation"] as const
export const EXPERIMENT_STATUSES = ["design", "cancelled"] as const
export const EXPERIMENT_METRICS = [
  "conversion_rate",
  "contribution_per_order",
] as const

/** Store prices are int4 columns; well above any store price. */
export const MAX_PRICE_MINOR = 2_147_483_647
/** Default age after which a proposal's cost data counts as stale (24 hours). */
export const DEFAULT_COST_MAX_AGE_S = 24 * 3600
/** Default exchange-rate age when the proposal names none (24 hours). */
export const DEFAULT_RATE_MAX_AGE_S = 24 * 3600

export const ID = /^[A-Za-z0-9_-]{1,128}$/
export const CODE = /^[a-z0-9_]{1,64}$/

const id = z.string().regex(ID)
const price = z.number().int().positive().max(MAX_PRICE_MINOR)
const isoTime = z.iso.datetime({ offset: true })

/** Evidence without the parts the server derives (`now`, `last_change_at`). */
export const evidenceInputSchema = priceEvidenceSchema.omit({
  now: true,
  last_change_at: true,
})
export type EvidenceInput = z.infer<typeof evidenceInputSchema>

/** What a proposal is checked with; stored on the proposal as `inputs`. */
export const proposalInputsSchema = z.strictObject({
  cost_model: costModelSchema,
  rule_set: pricingRuleSetSchema,
  evidence: evidenceInputSchema,
  /** The rate the cost model was converted with, if any. */
  exchange_rate: exchangeRateSchema.nullable().default(null),
  exchange_rate_max_age_s: z
    .number()
    .int()
    .min(0)
    .max(30 * 24 * 3600)
    .default(DEFAULT_RATE_MAX_AGE_S),
})
export type ProposalInputs = {
  cost_model: CostModel
  rule_set: PricingRuleSet
  evidence: EvidenceInput
  exchange_rate: ExchangeRate | null
  exchange_rate_max_age_s: number
  /** Where the server took the inputs from (SEC-W2-01). */
  sources?: CostSources
}

/** Stored references of a proposal's server-derived inputs. */
export type CostSources = {
  supplier_offer_id: string
  cost_profile_id: string
}

/**
 * Proposal request. The cost model, rule set, evidence and cost time are NOT
 * taken from the request (SEC-W2-01): the server derives them from the
 * supplier offer and the store's cost profile. `supplier_offer_id` only picks
 * one of the variant's offers when it has several.
 */
export const createProposalBody = z
  .strictObject({
    store_id: id,
    variant_id: id,
    region_id: id.nullable().default(null),
    mode: z.enum(["recommendation", "admin"]),
    /** Admin mode only: the price the admin proposes. */
    proposed_minor: price.optional(),
    /** Admin mode only: a reason code, never free text. */
    reason_code: z.string().regex(CODE).optional(),
    supplier_offer_id: id.optional(),
    idempotency_key: z
      .string()
      .regex(/^[A-Za-z0-9_:.-]{8,128}$/)
      .optional(),
  })
  .refine(
    (b) =>
      b.mode === "admin"
        ? b.proposed_minor !== undefined && b.reason_code !== undefined
        : b.proposed_minor === undefined,
    {
      message:
        "admin mode needs proposed_minor and reason_code; recommendation mode takes neither",
    }
  )
export type CreateProposalBody = z.infer<typeof createProposalBody>

/** Cost components a cost profile may set; supplier cost comes from the offer. */
export const PROFILE_COMPONENT_KEYS = [
  "supplier_shipping",
  "packaging",
  "return_allowance",
  "refund_allowance",
  "chargeback_allowance",
  "advertising_allocation",
  "other",
] as const
export type ProfileComponentKey = (typeof PROFILE_COMPONENT_KEYS)[number]

export const MAX_PROFILE_CHANGE_BP = 5000

const profileComponent = z.strictObject({
  amount_minor: z.number().int().min(0).max(MAX_PRICE_MINOR),
  class: z.enum(["known", "estimated", "allocated"]),
})
export type ProfileComponent = z.infer<typeof profileComponent>

/**
 * Store cost profile (server configuration, SEC-W2-01). Shipping is required;
 * a component left out counts as missing (never 0; that is the documented
 * default), and a given amount is at least 0. The rule set may not be
 * looser than D-030 (the schema's minimum margin).
 */
export const costProfileBody = z.strictObject({
  store_id: id,
  // IR-W2-16 F4: a stored profile may not allow more than a 50 % change.
  rule_set: pricingRuleSetSchema.refine(
    (r) => r.max_change_bp <= MAX_PROFILE_CHANGE_BP,
    { message: `max_change_bp must not exceed ${MAX_PROFILE_CHANGE_BP}` }
  ),
  components: z.strictObject(
    Object.fromEntries(
      PROFILE_COMPONENT_KEYS.map((k) => [
        k,
        k === "supplier_shipping"
          ? profileComponent
          : profileComponent.optional(),
      ])
    ) as Record<ProfileComponentKey, typeof profileComponent>
  ),
  fee_schedule: priceEvidenceSchema.shape.fee_schedule,
})
export type CostProfileBody = z.infer<typeof costProfileBody>

/** Canonical JSON: object keys sorted, so a jsonb round trip keeps the hash. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`
  }
  return JSON.stringify(v)
}

/**
 * Hash of a proposal's server-derived inputs and cost time; governance binds
 * an approval to it, so an approval covers exactly these numbers.
 */
export function inputsHash(inputs: ProposalInputs, cost_observed_at: Date) {
  return createHash("sha256")
    .update(
      canonicalJson({
        inputs,
        cost_observed_at: cost_observed_at.toISOString(),
      })
    )
    .digest("hex")
}

/** Price key of one store price: store, variant and region rule (or none). */
export function priceKey(
  store_id: string,
  variant_id: string,
  region_id: string | null
): string {
  return `${store_id}|${variant_id}|${region_id ?? ""}`
}

/**
 * Governance key of one apply attempt (contract 6.1: unique per attempt).
 * The attempt goes up whenever an attempt ends without a write, so a retry is
 * evaluated afresh (pauses, autonomy, approvals); only finishing a claimed
 * attempt reuses its key.
 */
export function applyIdempotencyKey(
  proposal_id: string,
  attempt: number
): string {
  return `price.apply:${proposal_id}:${attempt}`
}

/** Most a proposal's cost data may age before apply (default 24 h). */
export function costMaxAgeS(
  env: Record<string, string | undefined> = process.env
): number {
  const v = Number(env.PRICING_COST_MAX_AGE_S)
  return Number.isSafeInteger(v) && v > 0 ? v : DEFAULT_COST_MAX_AGE_S
}

/** Clock skew allowed for `cost_observed_at` in the future. */
export const MAX_COST_CLOCK_SKEW_S = 300

/**
 * The parameters governance binds an approval to (contract 6.3). Besides the
 * price change they carry what the approver must see (SEC-W2-01): the
 * margins, the rule results, the cost time and the hash of the inputs.
 */
export function applyParams(p: {
  store_id: string
  variant_id: string
  region_id: string | null
  currency: string
  current_minor: number
  proposed_minor: number
  inputs: ProposalInputs
  cost_observed_at: Date
  preview: Preview
}): Record<string, unknown> {
  return {
    variant_id: p.variant_id,
    store_id: p.store_id,
    region_id: p.region_id,
    currency: p.currency,
    expected_current_minor: p.current_minor,
    new_minor: p.proposed_minor,
    old_margin_bp: p.preview.old_margin_bp,
    new_margin_bp: p.preview.new_margin_bp,
    min_margin_bp: p.preview.min_margin_bp,
    rule_set_version: p.preview.rule_set_version,
    rule_results: p.preview.rule_results ?? [],
    cost_observed_at: p.cost_observed_at.toISOString(),
    cost_sources: p.inputs.sources ?? null,
    inputs_hash: inputsHash(p.inputs, p.cost_observed_at),
  }
}

/**
 * Medusa amounts are major units (number or decimal string): 25.95 -> 2595.
 * Exact on the decimal digits; null for anything that is not a non-negative
 * amount with at most `exponent` decimals or that exceeds MAX_PRICE_MINOR.
 */
export function majorToMinor(value: unknown, exponent = 2): number | null {
  let s: string
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null
    s = String(value)
    if (/e/i.test(s)) return null
  } else if (typeof value === "string") {
    s = value.trim()
  } else {
    return null
  }
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s)
  if (!m) return null
  const frac = (m[2] ?? "").replace(/0+$/, "")
  if (frac.length > exponent) return null
  const minor = Number(m[1] + frac.padEnd(exponent, "0"))
  return Number.isSafeInteger(minor) && minor <= MAX_PRICE_MINOR ? minor : null
}

/** Risk of a change from its size: >= 10 % high, >= 3 % medium (as recommend-v1). */
export function riskOf(change_bp: number): "low" | "medium" | "high" {
  const a = Math.abs(change_bp)
  return a >= 1000 ? "high" : a >= 300 ? "medium" : "low"
}

/** Change in basis points of the old price, truncated toward zero. */
export function changeBp(old_minor: number, new_minor: number): number {
  return ratioBp(subMinor(new_minor, old_minor), old_minor, "trunc")
}

const evidenceAt = (e: EvidenceInput, now: Date): PriceEvidence => ({
  ...e,
  now: now.toISOString(),
  last_change_at: null,
})

/**
 * Contribution margin (bp of the net price) at `price_minor`, or null with
 * the reason codes when it cannot be computed (incomplete costs, invalid
 * input, scope mismatch). Through `recommendPrice` unchanged.
 */
export function marginAt(
  inputs: Pick<ProposalInputs, "cost_model" | "rule_set" | "evidence">,
  price_minor: number,
  now: Date
): { margin_bp: number | null; recommendation: PriceRecommendation } {
  const rec = recommendPrice(
    inputs.cost_model,
    price_minor,
    inputs.rule_set,
    evidenceAt(inputs.evidence, now)
  )
  return { margin_bp: rec.current_margin_bp, recommendation: rec }
}

export type Preview = {
  old_minor: number
  new_minor: number
  currency: string
  change_bp: number
  old_margin_bp: number | null
  new_margin_bp: number | null
  min_margin_bp: number
  rule_set_version: string
  /** Contract 2.5: margins are estimates from the stored cost data. */
  label: "estimated"
  labels: string[]
  reason_codes: string[]
  assumptions: string[]
  confidence: "high" | "medium" | "low"
  risk: "low" | "medium" | "high"
  cost_observed_at: string
  /** Every rule and its result, for the approver (SEC-W2-01). */
  rule_results?: RuleResult[]
}

export type RuleResult = {
  rule: "margin_minimum" | "min_price" | "max_price" | "max_step" | "cooldown"
  result: "pass" | "fail" | "not_applicable"
}

export type ProposalCheck =
  | { ok: true; preview: Preview }
  | { ok: false; code: string; reason_codes: string[]; preview: Preview | null }

/**
 * Checks a price against the rule set and builds the preview. Every source
 * needs a computable margin at or above the rule minimum (D-030, D-032
 * item 1) and a price inside the rule's bounds. Admin proposals also keep the
 * step limit and the cooldown; a rollback skips both (it restores a price
 * that was live before). Recommendations come from `recommendPrice`, which
 * enforces all rules itself.
 */
export function checkProposal(args: {
  source: ProposalSource
  inputs: ProposalInputs
  current_minor: number
  proposed_minor: number
  last_change_at: Date | null
  cost_observed_at: string
  now: Date
  extra_reasons?: string[]
}): ProposalCheck {
  const { inputs, current_minor, proposed_minor, now } = args
  const r = inputs.rule_set
  const before = marginAt(inputs, current_minor, now)
  const after = marginAt(inputs, proposed_minor, now)
  const reasons = [...(args.extra_reasons ?? [])]
  const change = changeBp(current_minor, proposed_minor)
  const basePreview = (): Preview => ({
    old_minor: current_minor,
    new_minor: proposed_minor,
    currency: inputs.cost_model.currency,
    change_bp: change,
    old_margin_bp: before.margin_bp,
    new_margin_bp: after.margin_bp,
    min_margin_bp: r.min_contribution_margin_bp,
    rule_set_version: r.version,
    label: "estimated",
    labels: after.recommendation.labels,
    reason_codes: reasons,
    assumptions: after.recommendation.assumptions,
    confidence: after.recommendation.confidence,
    risk: riskOf(change),
    cost_observed_at: new Date(args.cost_observed_at).toISOString(),
  })
  const res = (ok: boolean | null): RuleResult["result"] =>
    ok === null ? "not_applicable" : ok ? "pass" : "fail"
  const admin = args.source === "admin"
  const results: RuleResult[] = [
    {
      rule: "margin_minimum",
      result: res(
        after.margin_bp !== null &&
          after.margin_bp >= r.min_contribution_margin_bp
      ),
    },
    {
      rule: "min_price",
      result: res(
        r.min_price_minor === undefined
          ? null
          : proposed_minor >= r.min_price_minor
      ),
    },
    {
      rule: "max_price",
      result: res(
        r.max_price_minor === undefined
          ? null
          : proposed_minor <= r.max_price_minor
      ),
    },
    {
      rule: "max_step",
      result: res(admin ? Math.abs(change) <= r.max_change_bp : null),
    },
    {
      rule: "cooldown",
      result: res(
        !admin
          ? null
          : !args.last_change_at ||
              now.getTime() - args.last_change_at.getTime() >=
                r.min_hours_between_changes * 3_600_000
      ),
    },
  ]
  const preview = (): Preview => ({ ...basePreview(), rule_results: results })
  const fail = (code: string, extra: string[] = []): ProposalCheck => {
    reasons.push(...extra)
    return { ok: false, code, reason_codes: reasons, preview: preview() }
  }
  const failed = (rule: RuleResult["rule"]) =>
    results.find((x) => x.rule === rule)?.result === "fail"

  if (proposed_minor === current_minor) return fail("no_change")
  if (after.margin_bp === null) {
    return fail(
      "margin_unknown",
      after.recommendation.reason_codes.filter(
        (c) => !c.startsWith("competitor_") && !c.startsWith("demand_")
      )
    )
  }
  if (failed("margin_minimum")) return fail("margin_below_minimum")
  if (failed("min_price")) return fail("below_min_price")
  if (failed("max_price")) return fail("above_max_price")
  if (failed("max_step")) return fail("change_exceeds_max_step")
  if (failed("cooldown")) return fail("cooldown_active")
  return { ok: true, preview: preview() }
}

export type AlertFinding = {
  kind: AlertKind
  severity: AlertSeverity
  details: Record<string, unknown>
}

/**
 * Alert conditions for one live store price (brief AG-012-02 item 6):
 * margin under the rule minimum at the current price, missing or stale cost
 * data, a stale exchange rate behind the cost model.
 */
export function evaluateAlerts(args: {
  inputs: ProposalInputs
  cost_observed_at: Date
  current_minor: number
  now: Date
  cost_max_age_s: number
}): AlertFinding[] {
  const { inputs, now } = args
  const out: AlertFinding[] = []
  const cost = evaluateCostModel(inputs.cost_model)
  const ageS = Math.floor(
    (now.getTime() - args.cost_observed_at.getTime()) / 1000
  )
  if (cost.status === "incomplete") {
    out.push({
      kind: "cost_data_missing",
      severity: "medium",
      details: {
        reason: "cost_incomplete",
        missing: cost.missing,
        currency_mismatch: cost.currency_mismatch,
      },
    })
  } else if (ageS > args.cost_max_age_s || ageS < 0) {
    out.push({
      kind: "cost_data_missing",
      severity: "medium",
      details: {
        reason: "cost_stale",
        age_s: ageS,
        max_age_s: args.cost_max_age_s,
      },
    })
  }
  if (
    inputs.exchange_rate &&
    !isRateFresh(inputs.exchange_rate, now, inputs.exchange_rate_max_age_s)
  ) {
    out.push({
      kind: "exchange_rate_stale",
      severity: "medium",
      details: {
        base: inputs.exchange_rate.base,
        quote: inputs.exchange_rate.quote,
        rate_version: inputs.exchange_rate.version,
        observed_at: inputs.exchange_rate.observed_at,
        max_age_s: inputs.exchange_rate_max_age_s,
      },
    })
  }
  const { margin_bp } = marginAt(inputs, args.current_minor, now)
  if (
    margin_bp !== null &&
    margin_bp < inputs.rule_set.min_contribution_margin_bp
  ) {
    out.push({
      kind: "margin_below_minimum",
      severity: "high",
      details: {
        current_minor: args.current_minor,
        margin_bp,
        min_margin_bp: inputs.rule_set.min_contribution_margin_bp,
        label: "estimated",
      },
    })
  }
  return out
}

/** One open alert per price key and kind. */
export function alertDedupeKey(
  store_id: string,
  variant_id: string,
  region_id: string | null,
  kind: AlertKind
): string {
  return `pricing:${kind}:${priceKey(store_id, variant_id, region_id)}`
}

export const EXPERIMENT_POPULATIONS = [
  "all_visitors",
  "new_visitors",
  "returning_visitors",
] as const
export const EXPERIMENT_STOPPING = [
  "margin_below_guardrail",
  "conversion_drop",
  "refund_rate_above_threshold",
  "period_end",
] as const
export const EXPERIMENT_ANALYSES = [
  "two_proportion_z",
  "contribution_difference",
] as const
export const EXPERIMENT_MAX_DAYS = 90
const DAY_MS = 86_400_000

/**
 * Design fields of an experiment (PROMPT-012 item 59). A record only: no
 * field can switch a price or start a run. The population is a fixed list of
 * non-personal groups (no sensitive characteristics, no individual prices),
 * the period is bounded, and the guardrails keep every arm above the floor.
 */
export const experimentDesign = z
  .strictObject({
    hypothesis: z.string().min(10).max(500),
    target_population: z.enum(EXPERIMENT_POPULATIONS),
    period: z.strictObject({ starts_at: isoTime, ends_at: isoTime }),
    guardrails: z.strictObject({
      min_margin_bp: z.number().int().min(0).max(10000),
      max_arm_deviation_bp: z.number().int().min(1).max(5000),
    }),
    min_evidence: z.strictObject({
      min_orders_per_arm: z.number().int().min(1).max(1_000_000),
      min_days: z.number().int().min(1).max(EXPERIMENT_MAX_DAYS),
    }),
    stopping_conditions: z
      .array(z.enum(EXPERIMENT_STOPPING))
      .min(1)
      .max(EXPERIMENT_STOPPING.length)
      .refine((a) => new Set(a).size === a.length, {
        message: "stopping conditions must be distinct",
      }),
    outcome_analysis: z.enum(EXPERIMENT_ANALYSES),
  })
  .refine(
    (d) => {
      const a = Date.parse(d.period.starts_at)
      const b = Date.parse(d.period.ends_at)
      return (
        Number.isFinite(a) &&
        Number.isFinite(b) &&
        b > a &&
        b - a <= EXPERIMENT_MAX_DAYS * DAY_MS &&
        b - a >= d.min_evidence.min_days * DAY_MS
      )
    },
    {
      message:
        "period must end after it starts, last at most 90 days and cover min_evidence.min_days",
    }
  )
export type ExperimentDesign = z.infer<typeof experimentDesign>

export const experimentBody = z.strictObject({
  store_id: id,
  variant_id: id,
  name: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[\p{L}\p{N} _.,:()-]+$/u),
  metric: z.enum(EXPERIMENT_METRICS),
  arms: z
    .array(
      z.strictObject({
        label: z.string().regex(/^[a-z0-9_]{1,32}$/),
        price_minor: price,
      })
    )
    .min(2)
    .max(4)
    .refine((a) => new Set(a.map((x) => x.label)).size === a.length, {
      message: "arm labels must be distinct",
    }),
  design: experimentDesign,
})

/** Untrusted competitor rows from an authorised source. */
export const competitorRowSchema = z.strictObject({
  variant_id: id,
  source_ref: z.string().min(1).max(256),
  price_minor: price,
  currency: z.literal("eur"),
  observed_at: isoTime,
})
export type CompetitorRow = z.infer<typeof competitorRowSchema>

export type RefundRateStats = { orders: number; refunded_orders: number }

/**
 * Excessive refund rate (PROMPT-012 item 60): refunded orders over orders in
 * the window, in basis points, rounded half up. Too few orders = no finding
 * (not enough evidence), never a guess. Integer arithmetic only.
 */
export function evaluateRefundRate(
  stats: RefundRateStats,
  threshold_bp = REFUND_RATE_ALERT_BP,
  min_orders = REFUND_RATE_MIN_ORDERS
): AlertFinding | null {
  const { orders, refunded_orders } = stats
  if (
    !Number.isSafeInteger(orders) ||
    !Number.isSafeInteger(refunded_orders) ||
    orders < 0 ||
    refunded_orders < 0 ||
    refunded_orders > orders ||
    orders < min_orders
  )
    return null
  const rate_bp = Math.floor((refunded_orders * 20000 + orders) / (2 * orders))
  if (rate_bp < threshold_bp) return null
  return {
    kind: "refund_rate_high",
    severity: rate_bp >= 2 * threshold_bp ? "high" : "medium",
    details: {
      orders,
      refunded_orders,
      rate_bp,
      threshold_bp,
      window_days: ALERT_WINDOW_DAYS,
      lag_days: REFUND_LAG_DAYS,
      label: "actual",
    },
  }
}

export type ShippingStats = {
  recent_count: number
  recent_sum_minor: number
  prior_count: number
  prior_sum_minor: number
}

/**
 * Shipping-cost change: mean measured shipping cost per line in the recent
 * window against the prior window. Either window under the minimum sample
 * count, or a zero prior mean, gives no finding. Integer basis points.
 */
export function evaluateShippingChange(
  s: ShippingStats,
  threshold_bp = SHIPPING_CHANGE_ALERT_BP,
  min_samples = SHIPPING_MIN_SAMPLES
): AlertFinding | null {
  const nums = [
    s.recent_count,
    s.recent_sum_minor,
    s.prior_count,
    s.prior_sum_minor,
  ]
  if (!nums.every((n) => Number.isSafeInteger(n) && n >= 0)) return null
  if (s.recent_count < min_samples || s.prior_count < min_samples) return null
  if (s.prior_sum_minor === 0) return null
  // compare sum_r / n_r with sum_p / n_p without division: (r*np - p*nr) / (p*nr)
  const num =
    s.recent_sum_minor * s.prior_count - s.prior_sum_minor * s.recent_count
  const den = s.prior_sum_minor * s.recent_count
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den)) return null
  const abs = Math.abs(num)
  const change_bp = Math.floor((abs * 20000 + den) / (2 * den))
  if (change_bp < threshold_bp) return null
  return {
    kind: "shipping_cost_changed",
    severity: change_bp >= 2 * threshold_bp ? "high" : "medium",
    details: {
      direction: num > 0 ? "up" : "down",
      change_bp,
      threshold_bp,
      recent_count: s.recent_count,
      prior_count: s.prior_count,
      window_days: ALERT_WINDOW_DAYS,
      label: "estimated",
    },
  }
}
