import { model } from "@medusajs/framework/utils"

/**
 * Server configuration of one store's pricing (SEC-W2-01): the rule set, the
 * non-supplier cost components and the payment fee schedule. Insert only; the
 * newest row of a store counts. A proposal never takes these from its
 * request: it copies the newest profile and the supplier offer's cost and
 * binds a hash of both into the governance parameters.
 */
const PricingCostProfile = model
  .define("pricing_cost_profile", {
    id: model.id({ prefix: "pcprof" }).primaryKey(),
    store_id: model.text(),
    market: model.text(),
    currency: model.text(),
    rule_set: model.json(),
    components: model.json(),
    fee_schedule: model.json().nullable(),
    entered_by: model.text(),
    entered_at: model.dateTime(),
  })
  .indexes([{ on: ["store_id", "entered_at"] }])

export default PricingCostProfile
