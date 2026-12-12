import { model } from "@medusajs/framework/utils"
import { ALERT_KINDS, ALERT_SEVERITIES, ALERT_STATUSES } from "../rules"

/**
 * A profitability alert for one store price (commerce-operations.md 7.3).
 * At most one open alert per `dedupe_key` (partial unique index); the job
 * resolves it when the condition is gone. Alerts never change a price.
 */
const PricingAlert = model
  .define("pricing_alert", {
    id: model.id({ prefix: "palert" }).primaryKey(),
    store_id: model.text(),
    variant_id: model.text(),
    region_id: model.text().nullable(),
    kind: model.enum([...ALERT_KINDS]),
    severity: model.enum([...ALERT_SEVERITIES]),
    status: model.enum([...ALERT_STATUSES]).default("open"),
    dedupe_key: model.text(),
    details: model.json(),
    exception_id: model.text().nullable(),
    first_seen_at: model.dateTime(),
    last_seen_at: model.dateTime(),
    resolved_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["store_id", "status"] },
    { on: ["dedupe_key"], unique: true, where: "status = 'open'" },
  ])

export default PricingAlert
