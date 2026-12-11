import type {
  CheckResult,
  CheckStatus,
  CostInput,
  CostInputKind,
  Market,
  ValidationInputs,
} from "../types"
import { marketsOf } from "../types"
import {
  COMMERCIAL_FORMULA_ID,
  MARGIN_THRESHOLDS,
  NOT_INCLUDED,
  VAT_BP,
  VAT_LABEL,
} from "./constants"
import { contribution, type ContributionResult } from "./formula"

/**
 * Commercial checks of stage 6 (product-lifecycle.md section 7.1). Pure: no
 * database, network, clock or environment; freshness is measured against
 * `inputs.now`. An unusable input is a blocked pair with a reason code,
 * never a thrown error and never a zero.
 */

const POSITIVE_OR_ZERO = /^(0|[1-9][0-9]{0,17})$/
const SIGNED = /^(0|-?[1-9][0-9]{0,17})$/

type PairStatus = Extract<
  CheckStatus,
  "failed" | "blocked" | "passed_with_warnings" | "passed"
>
const SEVERITY: PairStatus[] = [
  "failed",
  "blocked",
  "passed_with_warnings",
  "passed",
]

type Pair = {
  variant_id: string
  market: Market
  status: PairStatus
  reasons: string[]
  calculation: ContributionResult | null
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function parseNonNegative(v: string | undefined): bigint | null {
  return v !== undefined && POSITIVE_OR_ZERO.test(v) ? BigInt(v) : null
}

/** Latest entry per key, ties broken by ID, so input order never matters. */
function latestCost(
  rows: CostInput[],
  link_id: string | null,
  market: Market,
  kind: CostInputKind
): CostInput | undefined {
  const time = (r: CostInput) => {
    const t = Date.parse(r.entered_at)
    return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY
  }
  let best: CostInput | undefined
  for (const r of rows) {
    if (r.kind !== kind || r.market !== market || r.link_id !== link_id) {
      continue
    }
    if (
      !best ||
      time(r) > time(best) ||
      (time(r) === time(best) && cmp(r.id, best.id) > 0)
    ) {
      best = r
    }
  }
  return best
}

function enteredCost(
  inputs: ValidationInputs,
  market: Market,
  kind: CostInputKind,
  link_id: string | null,
  code: string,
  reasons: string[]
): bigint | null {
  const row = latestCost(inputs.cost_inputs, link_id, market, kind)
  if (!row) {
    reasons.push(`${code}_missing`)
    return null
  }
  const n = parseNonNegative(row.value)
  if (n === null) reasons.push(`${code}_invalid`)
  return n
}

function evaluatePair(
  inputs: ValidationInputs,
  variant_id: string,
  market: Market
): Pair {
  const reasons: string[] = []
  let failed = false
  let gross: bigint | null = null

  const prices = inputs.prices.filter(
    (p) => p.variant_id === variant_id && p.market === market
  )
  if (prices.length === 0) reasons.push("price_missing")
  else if (prices.length > 1) reasons.push("price_ambiguous")
  else {
    const p = prices[0]
    if (p.includes_vat !== true) reasons.push("price_vat_basis_not_confirmed")
    if (p.price.currency !== "EUR") reasons.push("price_currency_not_eur")
    if (!SIGNED.test(p.price.amount_minor)) reasons.push("price_amount_invalid")
    else {
      const n = BigInt(p.price.amount_minor)
      if (n <= 0n) {
        failed = true
        reasons.push("price_not_positive")
      } else gross = n
    }
  }

  let net_cost: bigint | null = null
  const mapped = inputs.supplier_variants.filter(
    (s) => s.variant_id === variant_id
  )
  if (mapped.length === 0) reasons.push("supplier_variant_missing")
  else if (mapped.length > 1) reasons.push("supplier_variant_ambiguous")
  else {
    const s = mapped[0]
    if (s.cost === null) reasons.push("cost_missing")
    else {
      if (s.cost.currency !== "EUR") reasons.push("cost_currency_not_eur")
      net_cost = parseNonNegative(s.cost.amount_minor)
      if (net_cost === null) reasons.push("cost_amount_invalid")
    }
    if (s.cost_status !== "valid") reasons.push("cost_status_not_valid")
    if (s.cost_includes_vat !== false) {
      reasons.push("cost_includes_vat_not_false")
    }
    if (s.cost_observed_at === null) reasons.push("cost_observed_at_missing")
    else {
      const observed = Date.parse(s.cost_observed_at)
      const now = Date.parse(inputs.now)
      const max = inputs.supplier.cost_max_age_minutes
      if (!Number.isFinite(now)) reasons.push("now_invalid")
      else if (!Number.isFinite(observed) || observed > now) {
        reasons.push("cost_observed_at_invalid")
      } else if (!Number.isFinite(max) || max < 0) {
        reasons.push("cost_max_age_invalid")
      } else if (now - observed > max * 60000) reasons.push("cost_stale")
    }
  }

  const shipping = enteredCost(
    inputs,
    market,
    "shipping_cost_minor",
    inputs.link_id,
    "shipping_cost",
    reasons
  )
  const fee_bp = enteredCost(
    inputs,
    market,
    "payment_fee_bp",
    null,
    "payment_fee_bp",
    reasons
  )
  const fee_fixed = enteredCost(
    inputs,
    market,
    "payment_fee_fixed_minor",
    null,
    "payment_fee_fixed",
    reasons
  )

  const base = { variant_id, market, reasons }
  if (failed) return { ...base, status: "failed", calculation: null }
  if (
    reasons.length > 0 ||
    gross === null ||
    net_cost === null ||
    shipping === null ||
    fee_bp === null ||
    fee_fixed === null
  ) {
    return { ...base, status: "blocked", calculation: null }
  }

  const calculation = contribution({
    gross_price: gross,
    vat_bp: VAT_BP[market],
    net_cost,
    shipping_cost: shipping,
    fee_bp,
    fee_fixed,
  })
  const margin = BigInt(calculation.margin_bp)
  let status: PairStatus
  if (margin < MARGIN_THRESHOLDS.fail_below_bp) {
    status = "failed"
    reasons.push("margin_below_fail_threshold")
  } else if (margin < MARGIN_THRESHOLDS.warn_below_bp) {
    status = "passed_with_warnings"
    reasons.push("margin_below_warn_threshold")
  } else status = "passed"
  // Shipping and fees are operator assumptions: never a clean pass.
  if (status === "passed") {
    status = "passed_with_warnings"
    reasons.push("entered_costs_assumed")
  }
  return { ...base, status, calculation }
}

function noPendingAlert(inputs: ValidationInputs): CheckResult {
  const ids = [...inputs.pending_cost_alert_ids].sort(cmp)
  const pending = ids.length > 0
  return {
    check_id: "commercial.no_pending_alert",
    stage: 6,
    mandatory: true,
    status: pending ? "blocked" : "passed",
    evidence: "verified",
    details: { pending_cost_alert_ids: ids },
    message: pending
      ? `${ids.length} supplier cost alert(s) await a decision`
      : "No supplier cost alert is pending",
  }
}

function margin(inputs: ValidationInputs): CheckResult {
  const variantIds = [...new Set(inputs.variants.map((v) => v.id))].sort(cmp)
  const pairs: Pair[] = variantIds.flatMap((id) =>
    marketsOf(inputs).map((m) => evaluatePair(inputs, id, m))
  )
  const status: CheckStatus =
    pairs.length === 0
      ? "blocked"
      : (SEVERITY.find((s) => pairs.some((p) => p.status === s)) ?? "blocked")
  const calculated = pairs.some((p) => p.calculation !== null)
  const worst = pairs.filter((p) => p.status === status).length
  return {
    check_id: "commercial.margin",
    stage: 6,
    mandatory: true,
    status,
    evidence: calculated ? "assumed" : "unknown",
    details: {
      formula_id: COMMERCIAL_FORMULA_ID,
      vat_label: VAT_LABEL,
      vat_bp: { nl: String(VAT_BP.nl), de: String(VAT_BP.de) },
      thresholds_bp: {
        fail_below: String(MARGIN_THRESHOLDS.fail_below_bp),
        warn_below: String(MARGIN_THRESHOLDS.warn_below_bp),
      },
      not_included: [...NOT_INCLUDED],
      reasons: pairs.length === 0 ? ["no_variants"] : [],
      pairs: pairs.map((p) => ({
        variant_id: p.variant_id,
        market: p.market,
        status: p.status,
        reasons: p.reasons,
        calculation: p.calculation,
      })),
    },
    message:
      pairs.length === 0
        ? `Contribution margin cannot be checked: no variants (${VAT_LABEL})`
        : `Contribution margin ${status}: ${worst} of ${pairs.length} variant/market pairs (${VAT_LABEL}; excludes ${NOT_INCLUDED.join(", ")})`,
  }
}

/**
 * An automatic promotion lowers what the customer pays below the price the
 * margin uses, so the margin cannot be trusted while one could apply.
 */
function noPromotion(inputs: ValidationInputs): CheckResult {
  const ids = [...inputs.automatic_promotion_ids].sort(cmp)
  const found = ids.length > 0
  return {
    check_id: "commercial.no_promotion",
    stage: 6,
    mandatory: true,
    status: found ? "blocked" : "passed",
    evidence: "verified",
    details: { automatic_promotion_ids: ids },
    message: found
      ? `${ids.length} automatic promotion(s) could lower the price customers pay`
      : "No automatic promotion can lower the price customers pay",
  }
}

export function evaluateCommercial(inputs: ValidationInputs): CheckResult[] {
  return [noPendingAlert(inputs), margin(inputs), noPromotion(inputs)]
}
