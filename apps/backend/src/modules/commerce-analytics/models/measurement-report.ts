import { model } from "@medusajs/framework/utils"
import { MARKETS } from "../../../lib/validation/types"

/**
 * A fixed measurement report (product-lifecycle.md section 8.1) that must
 * read the same later. Append-only; `body` never holds an order, cart or
 * customer identifier.
 */
const MeasurementReport = model
  .define("measurement_report", {
    id: model.id({ prefix: "mrep" }).primaryKey(),
    store_id: model.text(),
    market: model.enum([...MARKETS]),
    period_from: model.dateTime(),
    period_to: model.dateTime(),
    rule_version: model.text(),
    generated_at: model.dateTime(),
    body: model.json(),
  })
  .indexes([{ on: ["store_id", "market", "generated_at"] }])

export default MeasurementReport
