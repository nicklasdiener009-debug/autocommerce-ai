import { model } from "@medusajs/framework/utils"

/**
 * Operator-entered cost (all `assumed`). Shipping is per link and market;
 * payment fees are per market with `link_id` null. Append-only; the latest
 * row per key counts. `entered_at` rises strictly per key.
 */
const ValidationCostInput = model
  .define("validation_cost_input", {
    id: model.id({ prefix: "vcost" }).primaryKey(),
    link_id: model.text().nullable(),
    market: model.enum(["nl", "de"]),
    kind: model.enum([
      "shipping_cost_minor",
      "payment_fee_bp",
      "payment_fee_fixed_minor",
    ]),
    /** Non-negative integer as a decimal string (minor units or basis points). */
    value: model.text(),
    entered_by: model.text(),
    entered_at: model.dateTime(),
  })
  .indexes([{ on: ["link_id", "market", "kind", "entered_at"] }])

export default ValidationCostInput
