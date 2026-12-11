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
] as const
export type AlertKind = (typeof ALERT_KINDS)[number]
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
/** Default age after which a proposal's cost data counts as stale (7 days). */
export const DEFAULT_COST_MAX_AGE_S = 7 * 24 * 3600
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
}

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
    cost_observed_at: isoTime,
    inputs: proposalInputsSchema,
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

/** Price key of one store price: store, variant and region rule (or none). */
export function priceKey(
  store_id: string,
  variant_id: string,
  region_id: string | null
): string {
  return `${store_id}|${variant_id}|${region_id ?? ""}`
}

/** Governance key of a proposal: a proposal is applied at most once. */
export function applyIdempotencyKey(proposal_id: string): string {
  return `price.apply:${proposal_id}`
}

/** The parameters governance binds an approval to (contract 6.3). */
export function applyParams(p: {
  store_id: string
  variant_id: string
  region_id: string | null
  currency: string
  current_minor: number
  proposed_minor: number
}): Record<string, unknown> {
  return {
    variant_id: p.variant_id,
    store_id: p.store_id,
    region_id: p.region_id,
    currency: p.currency,
    expected_current_minor: p.current_minor,
    new_minor: p.proposed_minor,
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
  const preview = (): Preview => ({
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
  const fail = (code: string, extra: string[] = []): ProposalCheck => {
    reasons.push(...extra)
    return { ok: false, code, reason_codes: reasons, preview: preview() }
  }

  if (proposed_minor === current_minor) return fail("no_change")
  if (after.margin_bp === null) {
    return fail(
      "margin_unknown",
      after.recommendation.reason_codes.filter(
        (c) => !c.startsWith("competitor_") && !c.startsWith("demand_")
      )
    )
  }
  if (after.margin_bp < r.min_contribution_margin_bp)
    return fail("margin_below_minimum")
  if (r.min_price_minor !== undefined && proposed_minor < r.min_price_minor)
    return fail("below_min_price")
  if (r.max_price_minor !== undefined && proposed_minor > r.max_price_minor)
    return fail("above_max_price")
  if (args.source === "admin") {
    if (Math.abs(change) > r.max_change_bp)
      return fail("change_exceeds_max_step")
    if (
      args.last_change_at &&
      now.getTime() - args.last_change_at.getTime() <
        r.min_hours_between_changes * 3_600_000
    )
      return fail("cooldown_active")
  }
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
