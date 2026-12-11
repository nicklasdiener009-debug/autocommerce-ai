import { model } from "@medusajs/framework/utils"

/**
 * Autonomy level per scope (6.5), append-only: the latest row per
 * `scope_key` (canonical JSON of action, agent, store, market, supplier,
 * risk) wins. Level >= 3 for an external or financial action needs an owner
 * `decision_ref`.
 */
const AutonomySetting = model
  .define("autonomy_setting", {
    id: model.id({ prefix: "gaut" }).primaryKey(),
    scope_key: model.text(),
    action: model.text(),
    agent_id: model.text().nullable(),
    store_id: model.text().nullable(),
    market: model.text().nullable(),
    supplier_id: model.text().nullable(),
    risk: model.enum(["low", "medium", "high"]).nullable(),
    level: model.number(),
    max_amount_minor: model.bigNumber().nullable(),
    currency: model.text().nullable(),
    set_by: model.text(),
    set_at: model.dateTime(),
    decision_ref: model.text().nullable(),
  })
  .indexes([{ on: ["action", "scope_key", "set_at"] }])

export default AutonomySetting
