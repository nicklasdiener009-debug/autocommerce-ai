import { MedusaError } from "@medusajs/framework/utils"
import { divRoundHalfUp } from "../ops/money"
import { mulMinor } from "../pricing/int"
import { roasBp } from "../pricing/profitability"
import { MARKETING_RULES_VERSION } from "./types"
import { MAX_CAMPAIGN_DAYS } from "./budget"

/**
 * Optimisation recommendations and experiment designs (brief deliverable 6).
 * Proposals only: nothing here changes a budget, pauses, scales or starts a
 * test. Every output is `status: "proposal"`, `executes: false`,
 * `approval_required: true`. Following PROMPT-008's small-number rule
 * (`measurement-v1`, D-033 (6)), below 30 verified paid orders a campaign gets
 * counts only, and from 30 the words are "review", never "stop" or "scale".
 */

export const OPTIMISE_RULE_ID = "optimise-v1"
export const MIN_VERIFIED_ORDERS = 30

export type RecommendationCode =
  | "insufficient_data"
  | "review_cac_above_break_even"
  | "review_roas_below_break_even"
  | "review_attribution_gap"
  | "within_break_even"

export type Recommendation = {
  rule_id: typeof OPTIMISE_RULE_ID
  rule_version: typeof MARKETING_RULES_VERSION
  campaign_id: string
  status: "proposal"
  executes: false
  approval_required: true
  codes: RecommendationCode[]
  evidence: {
    verified_orders: number
    provider_conversions: number
    spend_minor: number | null
    spend_final: boolean
    verified_cac_minor: number | null
    verified_roas_bp: number | null
    break_even_cac_minor: number
    break_even_roas_bp: number | null
  }
  label: "estimated"
  causal: false
}

export function recommend(input: {
  campaign_id: string
  break_even_cac_minor: number
  break_even_roas_bp: number | null
  verified_orders: number
  verified_net_sales_minor: number
  provider_conversions: number
  spend_minor: number | null
  spend_final: boolean
}): Recommendation {
  const enough =
    input.verified_orders >= MIN_VERIFIED_ORDERS &&
    input.spend_final &&
    input.spend_minor !== null
  const cac =
    enough && input.verified_orders > 0
      ? divRoundHalfUp(input.spend_minor as number, input.verified_orders)
      : null
  const roas =
    enough && (input.spend_minor as number) > 0
      ? roasBp(input.verified_net_sales_minor, input.spend_minor as number)
      : null
  const codes: RecommendationCode[] = []
  if (!enough) {
    codes.push("insufficient_data")
  } else {
    if (cac !== null && cac > input.break_even_cac_minor) {
      codes.push("review_cac_above_break_even")
    }
    if (
      roas !== null &&
      (input.break_even_roas_bp === null || roas < input.break_even_roas_bp)
    ) {
      codes.push("review_roas_below_break_even")
    }
  }
  // Provider claims more than twice what we can verify: look at attribution first.
  if (input.provider_conversions > 2 * input.verified_orders) {
    codes.push("review_attribution_gap")
  }
  if (enough && !codes.length) codes.push("within_break_even")
  return {
    rule_id: OPTIMISE_RULE_ID,
    rule_version: MARKETING_RULES_VERSION,
    campaign_id: input.campaign_id,
    status: "proposal",
    executes: false,
    approval_required: true,
    codes,
    evidence: {
      verified_orders: input.verified_orders,
      provider_conversions: input.provider_conversions,
      spend_minor: input.spend_minor,
      spend_final: input.spend_final,
      verified_cac_minor: cac,
      verified_roas_bp: roas,
      break_even_cac_minor: input.break_even_cac_minor,
      break_even_roas_bp: input.break_even_roas_bp,
    },
    label: "estimated",
    causal: false,
  }
}

export const EXPERIMENT_METRICS = [
  "verified_paid_orders",
  "verified_net_sales",
] as const
export type ExperimentMetric = (typeof EXPERIMENT_METRICS)[number]

export type ExperimentDesignInput = {
  plan_id: string
  hypothesis_code: string
  metric: ExperimentMetric
  arms: { creative_id: string; split_bp: number }[]
  max_days: number
  min_orders_per_arm?: number
  break_even_cac_minor: number
}

export type ExperimentDesign = {
  rule_id: typeof OPTIMISE_RULE_ID
  rule_version: typeof MARKETING_RULES_VERSION
  status: "proposal"
  executes: false
  approval_required: true
  plan_id: string
  hypothesis_code: string
  metric: ExperimentMetric
  arms: { creative_id: string; split_bp: number }[]
  max_days: number
  min_orders_per_arm: number
  /** Spend at which every arm reaches its minimum at break-even CAC: an upper bound to budget, not a forecast. */
  break_even_budget_minor: number
  label: "estimated"
  stop_rule: "max_days_or_budget_reached"
  causal_claim_allowed: false
}

const bad = (m: string) => new MedusaError(MedusaError.Types.INVALID_DATA, m)

export function designExperiment(
  input: ExperimentDesignInput
): ExperimentDesign {
  const arms = input.arms ?? []
  if (arms.length < 2 || arms.length > 4) throw bad("invalid_arms: 2 to 4")
  if (new Set(arms.map((a) => a.creative_id)).size !== arms.length) {
    throw bad("invalid_arms: duplicate creative")
  }
  if (
    arms.some(
      (a) =>
        !Number.isSafeInteger(a.split_bp) ||
        a.split_bp < 1000 ||
        a.split_bp > 9000
    ) ||
    arms.reduce((n, a) => n + a.split_bp, 0) !== 10000
  ) {
    throw bad("invalid_split: each 1000-9000 bp, total 10000")
  }
  if (
    !Number.isSafeInteger(input.max_days) ||
    input.max_days < 7 ||
    input.max_days > MAX_CAMPAIGN_DAYS
  ) {
    throw bad("invalid_max_days")
  }
  const min = input.min_orders_per_arm ?? MIN_VERIFIED_ORDERS
  if (!Number.isSafeInteger(min) || min < MIN_VERIFIED_ORDERS || min > 10_000) {
    throw bad("invalid_min_orders")
  }
  if (
    !Number.isSafeInteger(input.break_even_cac_minor) ||
    input.break_even_cac_minor < 0
  ) {
    throw bad("invalid_break_even_cac")
  }
  return {
    rule_id: OPTIMISE_RULE_ID,
    rule_version: MARKETING_RULES_VERSION,
    status: "proposal",
    executes: false,
    approval_required: true,
    plan_id: input.plan_id,
    hypothesis_code: input.hypothesis_code,
    metric: input.metric,
    arms: arms.map((a) => ({
      creative_id: a.creative_id,
      split_bp: a.split_bp,
    })),
    max_days: input.max_days,
    min_orders_per_arm: min,
    break_even_budget_minor: mulMinor(
      mulMinor(input.break_even_cac_minor, min),
      arms.length
    ),
    label: "estimated",
    stop_rule: "max_days_or_budget_reached",
    causal_claim_allowed: false,
  }
}
