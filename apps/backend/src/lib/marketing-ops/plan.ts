import { breakEvenCac, breakEvenRoasBp } from "../pricing/profitability"
import {
  MARKET_CURRENCY,
  MARKETING_RULES_VERSION,
  type PlanMarket,
} from "./types"

/**
 * Plan eligibility and economics (brief AG-013-02 deliverable 1).
 *
 * A marketing plan may exist only for a product whose newest finished
 * validation run for the plan's store passed (PROMPT-006, product-lifecycle.md
 * 7.1) and whose `commercial.margin` check holds a contribution estimate for
 * the plan's market. The plan shows break-even CAC and ROAS computed with the
 * PROMPT-012 formulas (`src/lib/pricing`, FORMULAS.md 2.11-2.12).
 *
 * Interpretations (reported to the lead as "Contract text proposed"):
 * - One unit per order and one order per new customer (GUESS) turns the
 *   per-unit contribution estimate into the break-even CAC.
 * - When several variants have estimates, the lowest contribution (the worst
 *   case) is used, so the plan never looks better than its weakest variant.
 * - The estimate is `estimated` (validation's shipping and fees are operator
 *   assumptions, evidence `assumed`), never `actual`.
 */

export const PLAN_FORMULA_ID = "plan-economics-v1"

/** Validation statuses that allow a plan (passed with warnings is still a pass). */
const PASSING = ["passed", "passed_with_warnings"] as const

export type MarginPair = {
  variant_id: string
  market: string
  status: string
  /** `commercial.margin` calculation (decimal strings), null when not computed. */
  calculation: {
    net_price: string
    contribution: string
    margin_bp: string
  } | null
}

/** What the app container reads from the product validation module. */
export type ValidationFacts = {
  run_id: string
  link_id: string
  product_id: string
  store_id: string | null
  /** `effective_status` of the run (`expired` when expired). */
  effective_status: string
  finished_at: string | null
  margin_pairs: MarginPair[]
}

export type PlanRequest = {
  store_id: string
  market: PlanMarket
  /** Narrow to one variant; default: every variant of the product. */
  variant_id?: string | null
  /** Optional target cost per acquisition the plan aims at. */
  target_cac_minor?: number | null
}

export type PlanEconomics = {
  formula_id: typeof PLAN_FORMULA_ID
  rule_version: typeof MARKETING_RULES_VERSION
  currency: string
  variant_id: string
  net_price_minor: number
  contribution_before_advertising_minor: number
  contribution_margin_bp: number
  break_even_cac_minor: number
  /** null when the contribution is 0 or less (no ROAS breaks even). */
  break_even_roas_bp: number | null
  target_cac_minor: number | null
  label: "estimated"
  assumptions: string[]
  validation_run_id: string
  /** When the validation run that produced the estimate finished (governance `data_observed_at`). */
  data_observed_at: string | null
}

export type PlanEligibilityReason =
  | "validation_missing"
  | "validation_other_store"
  | "validation_expired"
  | "validation_not_passed"
  | "profitability_estimate_missing"
  | "not_profitable"
  | "target_cac_above_break_even"
  | "invalid_target"

export type PlanEvaluation =
  | { eligible: true; economics: PlanEconomics }
  | { eligible: false; reasons: PlanEligibilityReason[] }

const INT = /^-?\d{1,15}$/

function toInt(value: string): number | null {
  if (!INT.test(value)) return null
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : null
}

export function evaluatePlan(
  facts: ValidationFacts | null,
  req: PlanRequest
): PlanEvaluation {
  if (!facts) return { eligible: false, reasons: ["validation_missing"] }
  // Runs without a store are eligible for no store (product-lifecycle.md 7.2).
  if (facts.store_id !== req.store_id) {
    return { eligible: false, reasons: ["validation_other_store"] }
  }
  if (facts.effective_status === "expired") {
    return { eligible: false, reasons: ["validation_expired"] }
  }
  if (!(PASSING as readonly string[]).includes(facts.effective_status)) {
    return { eligible: false, reasons: ["validation_not_passed"] }
  }
  if (
    req.target_cac_minor !== undefined &&
    req.target_cac_minor !== null &&
    (!Number.isSafeInteger(req.target_cac_minor) || req.target_cac_minor < 0)
  ) {
    return { eligible: false, reasons: ["invalid_target"] }
  }

  const candidates: {
    variant_id: string
    net: number
    contribution: number
    margin_bp: number
  }[] = []
  for (const p of facts.margin_pairs) {
    if (p.market !== req.market) continue
    if (req.variant_id && p.variant_id !== req.variant_id) continue
    if (!(PASSING as readonly string[]).includes(p.status)) continue
    if (!p.calculation) continue
    const net = toInt(p.calculation.net_price)
    const contribution = toInt(p.calculation.contribution)
    const margin_bp = toInt(p.calculation.margin_bp)
    if (net === null || contribution === null || margin_bp === null) continue
    if (net <= 0) continue
    candidates.push({ variant_id: p.variant_id, net, contribution, margin_bp })
  }
  if (!candidates.length) {
    return { eligible: false, reasons: ["profitability_estimate_missing"] }
  }
  // Worst case: lowest contribution, ties by variant id for determinism.
  candidates.sort(
    (a, b) =>
      a.contribution - b.contribution ||
      (a.variant_id < b.variant_id ? -1 : a.variant_id > b.variant_id ? 1 : 0)
  )
  const worst = candidates[0]
  if (worst.contribution <= 0) {
    return { eligible: false, reasons: ["not_profitable"] }
  }
  const be_cac = breakEvenCac(worst.contribution, 1) as number
  const be_roas = breakEvenRoasBp(worst.net, worst.contribution)
  const target = req.target_cac_minor ?? null
  if (target !== null && target > be_cac) {
    return { eligible: false, reasons: ["target_cac_above_break_even"] }
  }
  return {
    eligible: true,
    economics: {
      formula_id: PLAN_FORMULA_ID,
      rule_version: MARKETING_RULES_VERSION,
      currency: MARKET_CURRENCY[req.market],
      variant_id: worst.variant_id,
      net_price_minor: worst.net,
      contribution_before_advertising_minor: worst.contribution,
      contribution_margin_bp: worst.margin_bp,
      break_even_cac_minor: be_cac,
      break_even_roas_bp: be_roas,
      target_cac_minor: target,
      label: "estimated",
      assumptions: [
        "one_unit_per_order",
        "one_order_per_new_customer",
        "validation_costs_assumed",
        "worst_variant_used",
      ],
      validation_run_id: facts.run_id,
      data_observed_at: facts.finished_at,
    },
  }
}
