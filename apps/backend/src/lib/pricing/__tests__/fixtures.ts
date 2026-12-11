import {
  COST_COMPONENT_KEYS,
  type CostClass,
  type CostComponentKey,
  type CostModel,
} from "../cost-model"
import type { PriceEvidence } from "../recommend"
import type { PricingRuleSet } from "../rules"

/** Synthetic test data only (no real supplier, product or person). */
export function costModel(
  amounts: Partial<Record<CostComponentKey, number | null>> = {},
  classes: Partial<Record<CostComponentKey, CostClass>> = {},
  patch: Partial<CostModel> = {}
): CostModel {
  const base: Record<CostComponentKey, number | null> = {
    supplier_cost: 2000,
    supplier_shipping: 500,
    payment_fee: 100,
    fx_cost: 0,
    packaging: 0,
    return_allowance: 0,
    refund_allowance: 0,
    chargeback_allowance: 0,
    advertising_allocation: 0,
    other: 0,
    ...amounts,
  }
  const components = Object.fromEntries(
    COST_COMPONENT_KEYS.map((k) => [
      k,
      {
        amount_minor: base[k],
        currency: "eur",
        class: base[k] === null ? "missing" : (classes[k] ?? "known"),
        source_ref: base[k] === null ? null : `fixture:${k}`,
      },
    ])
  ) as CostModel["components"]
  return {
    version: "cost-v1",
    variant_id: "variant_test_1",
    store_id: "acstore_test",
    market: "nl",
    currency: "eur",
    components,
    ...patch,
  }
}

export function rules(patch: Partial<PricingRuleSet> = {}): PricingRuleSet {
  return {
    version: "rules-test-1",
    min_contribution_margin_bp: 2000,
    max_change_bp: 10000,
    min_hours_between_changes: 24,
    rounding: "ends_95",
    currency: "eur",
    ...patch,
  }
}

export function evidence(patch: Partial<PriceEvidence> = {}): PriceEvidence {
  return {
    vat_bp: 2100,
    vat_basis: "test_configuration",
    fee_schedule: { fee_bp: 290, fee_fixed_minor: 25, class: "known" },
    now: "2026-12-11T12:00:00Z",
    last_change_at: null,
    competitor: { status: "unavailable" },
    demand: { status: "unavailable" },
    ...patch,
  }
}
