import { model } from "@medusajs/framework/utils"

/**
 * Emergency pause history (6.5), append-only: the latest row per
 * (scope, target) says whether that pause is active. Any actor may pause;
 * only an admin user lifts.
 */
const PauseSwitchEvent = model
  .define("pause_switch_event", {
    id: model.id({ prefix: "gpse" }).primaryKey(),
    scope_key: model.text(),
    scope: model.enum([
      "global",
      "store",
      "agent",
      "action_category",
      "supplier_orders",
      "advertising",
      "price_changes",
      "publication",
      "customer_messages",
    ]),
    target: model.text().nullable(),
    active: model.boolean(),
    reason: model.text(),
    set_by_type: model.enum(["admin", "system", "agent"]),
    set_by: model.text(),
    set_at: model.dateTime(),
  })
  .indexes([{ on: ["scope_key", "set_at"] }])

export default PauseSwitchEvent
