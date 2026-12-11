import {
  COST_COMPONENT_KEYS,
  type CostModel,
} from "../../../lib/pricing/cost-model"
import type { ProposalInputs } from "../../../modules/pricing/rules"

/** Synthetic cost data (FIXTURE): EUR, NL, D-021 test VAT. */
export function costModel(
  store_id = "acstore_a",
  variant_id = "variant_1",
  over: Partial<
    Record<(typeof COST_COMPONENT_KEYS)[number], number | null>
  > = {}
): CostModel {
  const base: Record<string, number | null> = {
    supplier_cost: 800,
    supplier_shipping: 300,
    payment_fee: 60,
    fx_cost: 0,
    packaging: 0,
    return_allowance: 0,
    refund_allowance: 0,
    chargeback_allowance: 0,
    advertising_allocation: 0,
    other: 0,
    ...over,
  }
  return {
    version: "cost-v1",
    variant_id,
    store_id,
    market: "nl",
    currency: "eur",
    components: Object.fromEntries(
      COST_COMPONENT_KEYS.map((k) => [
        k,
        {
          amount_minor: base[k],
          currency: "eur",
          class: base[k] === null ? "missing" : "known",
          source_ref: base[k] === null ? null : `fixture:${k}`,
        },
      ])
    ) as CostModel["components"],
  }
}

export function inputs(
  store_id = "acstore_a",
  variant_id = "variant_1",
  over: Partial<ProposalInputs> = {}
): ProposalInputs {
  return {
    cost_model: costModel(store_id, variant_id),
    rule_set: {
      version: "rules-fixture-1",
      min_contribution_margin_bp: 2000,
      max_change_bp: 2000,
      min_hours_between_changes: 0,
      rounding: "none",
    },
    evidence: {
      vat_bp: 2100,
      vat_basis: "test_configuration",
      fee_schedule: { fee_bp: 150, fee_fixed_minor: 25, class: "known" },
      competitor: { status: "unavailable" },
      demand: { status: "unavailable" },
    },
    exchange_rate: null,
    exchange_rate_max_age_s: 86400,
    ...over,
  }
}

export const NOW = new Date("2026-12-11T12:00:00.000Z")
