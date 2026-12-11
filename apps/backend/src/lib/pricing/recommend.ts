import { z } from "@medusajs/framework/zod"
import { applyBp, assertMinor, divCeil, divFloor, sumMinor } from "../ops/money"
import { contribution as contributionV1 } from "../validation/commercial/formula"
import { exponentOf } from "../currency/exponents"
import {
  COST_COMPONENT_KEYS,
  COST_MODEL_VERSION,
  costModelSchema,
  evaluateCostModel,
  type CostComponentKey,
  type CostModel,
} from "./cost-model"
import { mulMinor, ratioBp, subMinor } from "./int"
import { pricingRuleSetSchema, type PricingRuleSet } from "./rules"

/**
 * Deterministic price recommendation (commerce-operations.md section 7.2).
 * Formulas and the search are documented in FORMULAS.md section 3. Nothing
 * here applies a price: every result has `approval_required: true`, and the
 * apply step (wave 2) goes through governance `price.apply`.
 */
export const RECOMMEND_FORMULA_ID = "recommend-v1"
export const TEST_CONFIGURATION_LABEL = "TEST CONFIGURATION"

/** Upper bound on candidate prices examined per search (deterministic stop). */
export const MAX_SEARCH_STEPS = 200_000

const isoTime = z.iso.datetime({ offset: true })

const unavailable = z.object({ status: z.literal("unavailable") }).strict()

export const priceEvidenceSchema = z
  .object({
    /** VAT of the market in basis points; prices are VAT-inclusive (D-021). */
    vat_bp: z.number().int().min(0).max(10000),
    /** `test_configuration` for the D-021 test rates. */
    vat_basis: z.enum(["test_configuration", "confirmed"]),
    /** Payment fee schedule; the fee is recomputed for every candidate price. */
    fee_schedule: z
      .object({
        fee_bp: z.number().int().min(0).max(10000),
        fee_fixed_minor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        class: z.enum(["known", "estimated"]),
      })
      .strict()
      .nullable(),
    now: isoTime,
    last_change_at: isoTime.nullable(),
    competitor: z.union([
      unavailable,
      z
        .object({
          status: z.literal("supplied"),
          source_ref: z.string().min(1).max(256),
          observed_at: isoTime,
          price_minor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        })
        .strict(),
    ]),
    demand: z.union([
      unavailable,
      z
        .object({
          status: z.literal("supplied"),
          source_ref: z.string().min(1).max(256),
        })
        .strict(),
    ]),
  })
  .strict()

export type PriceEvidence = z.infer<typeof priceEvidenceSchema>

export type CostBreakdown = {
  at_price_minor: number
  vat_bp: number
  net_price_minor: number
  supplier_shipping_minor: number
  /** supplier_cost + fx_cost + packaging + allowances + advertising_allocation + other (present ones). */
  other_costs_minor: number
  payment_fee_minor: number
  contribution_minor: number
  contribution_margin_bp: number
  not_included: CostComponentKey[]
}

export type PriceRecommendation = {
  formula: typeof RECOMMEND_FORMULA_ID
  cost_model_version: typeof COST_MODEL_VERSION
  rule_set_version: string | null
  currency: string | null
  current_minor: number
  proposed_minor: number | null
  change_bp: number | null
  reason_codes: string[]
  cost_breakdown: CostBreakdown | null
  current_margin_bp: number | null
  /** Contribution margin at the proposed price, or at the current one when nothing is proposed. */
  estimated_margin_bp: number | null
  /** Lowest compliant price when a rule (such as the step limit) blocks reaching it. */
  required_price_minor: number | null
  assumptions: string[]
  confidence: "high" | "medium" | "low"
  risk: "low" | "medium" | "high"
  labels: string[]
  approval_required: true
}

const NON_FEE_NON_SHIPPING: readonly CostComponentKey[] =
  COST_COMPONENT_KEYS.filter(
    (k) => k !== "payment_fee" && k !== "supplier_shipping"
  )

type Unit = {
  vat_bp: number
  shipping: number
  other: number
  fee_bp: number
  fee_fixed: number
  not_included: CostComponentKey[]
}

/** Unit contribution at a VAT-inclusive price, through `contribution-v1` unchanged. */
function breakdownAt(price: number, u: Unit): CostBreakdown {
  const r = contributionV1({
    gross_price: BigInt(price),
    vat_bp: BigInt(u.vat_bp),
    net_cost: BigInt(u.other),
    shipping_cost: BigInt(u.shipping),
    fee_bp: BigInt(u.fee_bp),
    fee_fixed: BigInt(u.fee_fixed),
  })
  return {
    at_price_minor: price,
    vat_bp: u.vat_bp,
    net_price_minor: assertMinor(Number(r.net_price)),
    supplier_shipping_minor: u.shipping,
    other_costs_minor: u.other,
    payment_fee_minor: assertMinor(Number(r.payment_fee)),
    contribution_minor: assertMinor(Number(r.contribution)),
    contribution_margin_bp: assertMinor(Number(r.margin_bp)),
    not_included: u.not_included,
  }
}

/** Price grid of a rounding mode: step and offset in minor units. */
function grid(
  rounding: PricingRuleSet["rounding"],
  exponent: number
): { step: number; offset: number } | null {
  const unit = [1, 10, 100][exponent]
  switch (rounding) {
    case "none":
      return { step: 1, offset: 0 }
    case "whole":
      return { step: unit, offset: 0 }
    case "ends_95":
      return exponent === 2 ? { step: 100, offset: 95 } : null
    case "ends_99":
      return exponent === 2 ? { step: 100, offset: 99 } : null
  }
}

/** Smallest grid point >= x. */
function gridUp(x: number, g: { step: number; offset: number }): number {
  return sumMinor([
    mulMinor(divCeil(subMinor(x, g.offset), g.step), g.step),
    g.offset,
  ])
}

/** Largest grid point <= x. */
function gridDown(x: number, g: { step: number; offset: number }): number {
  const up = gridUp(x, g)
  return up === x ? up : subMinor(up, g.step)
}

/**
 * Lower bound L: no price below L can reach the minimum margin, because
 * `margin >= m` needs `net * (10000 - m) >= 10000 * (costs + fee)` and
 * `fee >= fee_fixed`. With `N = ceil(10000 * (costs + fee_fixed) / (10000 - m))`
 * and `net(p) = round_half_up(p * 10000 / (10000 + vat))`, the smallest p
 * with `net(p) >= N` is `ceil((2N - 1) * (10000 + vat) / 20000)`.
 */
export function marginLowerBound(
  u: Pick<Unit, "vat_bp" | "shipping" | "other" | "fee_fixed">,
  min_margin_bp: number
): number {
  const costs = sumMinor([u.shipping, u.other, u.fee_fixed])
  const n = Math.max(1, divCeil(mulMinor(costs, 10000), 10000 - min_margin_bp))
  return Math.max(
    1,
    divCeil(mulMinor(sumMinor([mulMinor(2, n), -1]), 10000 + u.vat_bp), 20000)
  )
}

/**
 * Upper bound U (null = none): no price above U can reach margin m.
 * `margin >= m` needs `net * (10000 - m) >= 10000 * fee >= p * fee_bp`, and
 * half-up rounding gives `2 * net * d <= 2 * p * 10000 + d` with
 * `d = 10000 + vat`. So with `D = fee_bp * d - (10000 - m) * 10000 > 0`,
 * every compliant p satisfies `p <= (10000 - m) * d / (2 * D)`. When D <= 0
 * the margin can still be reached at a high enough price: no bound.
 */
export function marginUpperBound(
  u: Pick<Unit, "vat_bp" | "fee_bp">,
  min_margin_bp: number
): number | null {
  const d = 10000 + u.vat_bp
  const big = subMinor(
    mulMinor(u.fee_bp, d),
    mulMinor(10000 - min_margin_bp, 10000)
  )
  if (big <= 0) return null
  return divFloor(mulMinor(10000 - min_margin_bp, d), mulMinor(2, big))
}

/** Risk of a proposal from the size of the change: >= 10 % high, >= 3 % medium. */
function riskOf(change_bp: number): PriceRecommendation["risk"] {
  const a = Math.abs(change_bp)
  return a >= 1000 ? "high" : a >= 300 ? "medium" : "low"
}

/**
 * Recommends a VAT-inclusive price for one variant. The result respects
 * every rule or proposes nothing (`proposed_minor: null`) with reason codes:
 * contribution margin >= `min_contribution_margin_bp` at the final rounded
 * price, inside `[min_price_minor, max_price_minor]`, change at most
 * `max_change_bp` of the current price, on the rounding grid, and no
 * proposal during `min_hours_between_changes` after the last change.
 * Competitor and demand inputs are `unavailable` unless supplied by an
 * authorised source; in v1 a supplied value is recorded, never used.
 */
export function recommendPrice(
  costModel: CostModel,
  current_minor: number,
  rules: PricingRuleSet,
  evidence: PriceEvidence
): PriceRecommendation {
  const reasons: string[] = []
  const assumptions: string[] = [
    "contribution is not profit: overhead, tools, salaries and income taxes are not included",
  ]
  const labels: string[] = []
  const out = (
    patch: Partial<PriceRecommendation> & {
      confidence: PriceRecommendation["confidence"]
    }
  ): PriceRecommendation => ({
    formula: RECOMMEND_FORMULA_ID,
    cost_model_version: COST_MODEL_VERSION,
    rule_set_version: null,
    currency: null,
    current_minor,
    proposed_minor: null,
    change_bp: null,
    reason_codes: reasons,
    cost_breakdown: null,
    current_margin_bp: null,
    estimated_margin_bp: null,
    required_price_minor: null,
    assumptions,
    risk: "low",
    labels,
    ...patch,
    approval_required: true,
  })

  if (!Number.isSafeInteger(current_minor) || current_minor <= 0) {
    reasons.push("invalid_current_price")
    return out({ confidence: "low" })
  }
  const rulesParsed = pricingRuleSetSchema.safeParse(rules)
  const modelParsed = costModelSchema.safeParse(costModel)
  const evidenceParsed = priceEvidenceSchema.safeParse(evidence)
  if (!rulesParsed.success) reasons.push("invalid_rules")
  if (!modelParsed.success) reasons.push("invalid_cost_model")
  if (!evidenceParsed.success) reasons.push("invalid_evidence")
  if (!rulesParsed.success || !modelParsed.success || !evidenceParsed.success) {
    return out({ confidence: "low" })
  }
  const r = rulesParsed.data as PricingRuleSet
  const model = modelParsed.data as CostModel
  const ev = evidenceParsed.data
  const base = { rule_set_version: r.version, currency: model.currency }

  if (ev.vat_basis === "test_configuration") {
    labels.push(TEST_CONFIGURATION_LABEL)
    assumptions.push(
      `vat_bp ${ev.vat_bp} is D-021 test configuration, not a tax policy`
    )
  }
  reasons.push(
    ev.competitor.status === "unavailable"
      ? "competitor_unavailable"
      : "competitor_informational_only"
  )
  reasons.push(
    ev.demand.status === "unavailable"
      ? "demand_unavailable"
      : "demand_informational_only"
  )

  if (
    (r.store_id !== undefined && r.store_id !== model.store_id) ||
    (r.market !== undefined && r.market !== model.market)
  ) {
    reasons.push("rule_scope_mismatch")
    return out({ ...base, confidence: "low" })
  }
  if (r.currency !== undefined && r.currency !== model.currency) {
    reasons.push("rule_currency_mismatch")
    return out({ ...base, confidence: "low" })
  }
  const g = grid(r.rounding, exponentOf(model.currency))
  if (!g) {
    reasons.push("rounding_unsupported_for_currency")
    return out({ ...base, confidence: "low" })
  }
  if (ev.last_change_at !== null) {
    const since = Date.parse(ev.now) - Date.parse(ev.last_change_at)
    if (since < r.min_hours_between_changes * 3_600_000) {
      reasons.push("cooldown_active")
      return out({ ...base, confidence: "low" })
    }
  }
  const costs = evaluateCostModel(model, NON_FEE_NON_SHIPPING)
  const ship = model.components.supplier_shipping
  if (
    costs.total_minor === null ||
    ship.amount_minor === null ||
    ship.currency !== model.currency
  ) {
    reasons.push("cost_incomplete")
    for (const k of costs.missing) reasons.push(`${k}_missing`)
    for (const k of costs.currency_mismatch)
      reasons.push(`${k}_currency_mismatch`)
    if (ship.amount_minor === null) reasons.push("supplier_shipping_missing")
    else if (ship.currency !== model.currency)
      reasons.push("supplier_shipping_currency_mismatch")
    return out({ ...base, confidence: "low" })
  }
  if (ev.fee_schedule === null) {
    reasons.push("cost_incomplete", "fee_schedule_missing")
    return out({ ...base, confidence: "low" })
  }
  assumptions.push(
    "payment fee recomputed from the fee schedule at each candidate price; the cost model payment_fee component is not used"
  )
  for (const k of costs.not_included)
    assumptions.push(`${k} not included (missing)`)

  const u: Unit = {
    vat_bp: ev.vat_bp,
    shipping: ship.amount_minor,
    other: costs.total_minor,
    fee_bp: ev.fee_schedule.fee_bp,
    fee_fixed: ev.fee_schedule.fee_fixed_minor,
    not_included: costs.not_included,
  }
  const m = r.min_contribution_margin_bp
  const ok = (p: number) => breakdownAt(p, u).contribution_margin_bp >= m
  const inBounds = (p: number) =>
    (r.min_price_minor === undefined || p >= r.min_price_minor) &&
    (r.max_price_minor === undefined || p <= r.max_price_minor)

  const allKnown =
    ship.class === "known" &&
    NON_FEE_NON_SHIPPING.every(
      (k) =>
        model.components[k].class === "known" ||
        model.components[k].class === "missing"
    ) &&
    ev.fee_schedule.class === "known"
  const confidence: PriceRecommendation["confidence"] =
    costs.not_included.length > 0
      ? "low"
      : allKnown && ev.vat_basis === "confirmed"
        ? "high"
        : "medium"

  const currentBreakdown = breakdownAt(current_minor, u)
  const currentMargin = currentBreakdown.contribution_margin_bp
  const withCurrent = { ...base, current_margin_bp: currentMargin, confidence }

  if (ok(current_minor) && inBounds(current_minor)) {
    reasons.push("current_price_compliant")
    return out({
      ...withCurrent,
      cost_breakdown: currentBreakdown,
      estimated_margin_bp: currentMargin,
    })
  }

  const step = applyBp(current_minor, r.max_change_bp, "floor")
  const stepHi = sumMinor([current_minor, step])
  const stepLo = Math.max(1, subMinor(current_minor, step))
  const goingDown =
    r.max_price_minor !== undefined && current_minor > r.max_price_minor

  const upper = marginUpperBound(u, m)
  let found: number | null = null
  let required: number | null = null
  let exhausted = false
  if (!goingDown) {
    reasons.push(
      ok(current_minor) ? "raise_to_min_price" : "raise_to_min_margin"
    )
    const ceiling = Math.min(
      r.max_price_minor ?? Number.MAX_SAFE_INTEGER,
      upper ?? Number.MAX_SAFE_INTEGER
    )
    let p = gridUp(
      Math.max(
        sumMinor([current_minor, 1]),
        r.min_price_minor ?? 1,
        marginLowerBound(u, m)
      ),
      g
    )
    for (let i = 0; p <= ceiling; i++, p = sumMinor([p, g.step])) {
      if (i >= MAX_SEARCH_STEPS) {
        exhausted = true
        break
      }
      if (ok(p)) {
        if (p <= stepHi) found = p
        else required = p
        break
      }
    }
  } else {
    reasons.push("lower_to_max_price")
    const floor = Math.max(1, r.min_price_minor ?? 1, marginLowerBound(u, m))
    let p = gridDown(
      Math.min(r.max_price_minor as number, upper ?? Number.MAX_SAFE_INTEGER),
      g
    )
    for (let i = 0; p >= floor; i++, p = subMinor(p, g.step)) {
      if (i >= MAX_SEARCH_STEPS) {
        exhausted = true
        break
      }
      if (ok(p)) {
        if (p >= stepLo) found = p
        else required = p
        break
      }
    }
  }

  if (found === null) {
    reasons.push(
      exhausted
        ? "search_limit_reached"
        : required !== null
          ? "change_exceeds_max_step"
          : "min_margin_unreachable_within_price_bounds"
    )
    return out({
      ...withCurrent,
      cost_breakdown: currentBreakdown,
      estimated_margin_bp: currentMargin,
      required_price_minor: required,
    })
  }
  if (r.rounding !== "none") reasons.push(`rounded_${r.rounding}`)
  const proposed = breakdownAt(found, u)
  const change_bp = ratioBp(
    subMinor(found, current_minor),
    current_minor,
    "trunc"
  )
  return out({
    ...withCurrent,
    proposed_minor: found,
    change_bp,
    cost_breakdown: proposed,
    estimated_margin_bp: proposed.contribution_margin_bp,
    risk: riskOf(change_bp),
  })
}
