import { model } from "@medusajs/framework/utils"

/**
 * An admin's acknowledgement of a pricing alert. Insert only (DB triggers):
 * one row per alert (unique `alert_id`), so a repeat is idempotent and the
 * first actor and time stay on record. An acknowledgement does not close the
 * alert and changes no price; the alerts job still resolves it.
 */
const PricingAlertAck = model
  .define("pricing_alert_ack", {
    id: model.id({ prefix: "palack" }).primaryKey(),
    store_id: model.text(),
    alert_id: model.text(),
    acknowledged_by: model.text(),
    acknowledged_at: model.dateTime(),
  })
  .indexes([{ on: ["alert_id"], unique: true }, { on: ["store_id"] }])

export default PricingAlertAck
