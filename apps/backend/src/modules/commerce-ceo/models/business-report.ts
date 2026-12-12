import { model } from "@medusajs/framework/utils"
import { REPORT_KINDS } from "../../../lib/commerce-ceo/types"

/**
 * A generated daily or weekly report (6.8, brief deliverable 6). A record
 * only; nothing is sent. Unique per (store_id, idempotency_key): the
 * scheduled job uses one key per period, so a rerun writes nothing new.
 */
const BusinessReport = model
  .define("business_report", {
    id: model.id({ prefix: "brep" }).primaryKey(),
    store_id: model.text(),
    kind: model.enum([...REPORT_KINDS]),
    period_start: model.dateTime(),
    period_end: model.dateTime(),
    idempotency_key: model.text(),
    body: model.json(),
    generated_by_type: model.text(),
    generated_by: model.text(),
  })
  .indexes([
    { on: ["store_id", "idempotency_key"], unique: true },
    { on: ["store_id", "kind", "period_start"] },
  ])

export default BusinessReport
