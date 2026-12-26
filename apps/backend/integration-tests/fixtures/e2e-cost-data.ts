import { assertE2eFixtures } from "./guard"
import type { ExecArgs } from "@medusajs/framework/types"
import { SUPPLIER_OFFER_MODULE } from "../../src/modules/supplier-offer"

/**
 * Cost data the e2e setup gives each store-priced product so the hourly
 * `pricing-alerts` job (FINAL-03) does not hold it with `cost_data_missing`:
 * a supplier offer with a valid cost, a store cost profile and one proposal
 * (never applied). Synthetic numbers; the margin at the live price stays well
 * above the rule minimum, so no `margin_below_minimum` alert follows.
 * apps/storefront/e2e/support/admin.ts (ensureCostData) carries a copy of the
 * profile for the e2e run; keep the two in step.
 */
export const E2E_COST_PROFILE = {
  supplier_cost_minor: "100",
  /** The proposal asks for the live price plus this (a change must be real). */
  proposal_step_minor: 50,
  profile: {
    rule_set: {
      version: "rules-e2e-1",
      min_contribution_margin_bp: 2000,
      max_change_bp: 2000,
      min_hours_between_changes: 0,
      rounding: "none",
    },
    components: {
      supplier_shipping: { amount_minor: 0, class: "known" },
      packaging: { amount_minor: 0, class: "known" },
      return_allowance: { amount_minor: 0, class: "estimated" },
      refund_allowance: { amount_minor: 0, class: "estimated" },
      chargeback_allowance: { amount_minor: 0, class: "estimated" },
      advertising_allocation: { amount_minor: 0, class: "allocated" },
      other: { amount_minor: 0, class: "estimated" },
    },
    fee_schedule: { fee_bp: 150, fee_fixed_minor: 25, class: "known" },
  },
} as const

/**
 * E2E fixture only: gives a variant one supplier offer with a valid cost
 * (the offer module has no admin route). Idempotent per variant. Runs only
 * with AC_E2E_FIXTURES=1 and AC_ENVIRONMENT=test outside production.
 *
 *   medusa exec ./integration-tests/fixtures/e2e-cost-data.ts <variant_id>
 */
const ID = /^[A-Za-z0-9_]{1,128}$/

export default async function e2eCostData({ container, args }: ExecArgs) {
  assertE2eFixtures("e2e-cost-data")
  const [variant_id] = args ?? []
  if (!ID.test(variant_id ?? ""))
    throw new Error("usage: e2e-cost-data <variant_id>")
  const offers = container.resolve(SUPPLIER_OFFER_MODULE) as any
  if ((await offers.listSupplierOffers({ variant_id })).length) return
  await offers.createSupplierOffers([
    {
      supplier_id: "sup_e2e_sim",
      external_variant_id: `ext_e2e_${variant_id}`,
      variant_id,
      cost_currency: "eur",
      cost_amount_minor: E2E_COST_PROFILE.supplier_cost_minor,
      cost_includes_vat: false,
      cost_observed_at: new Date(),
      cost_status: "valid",
    },
  ])
}
