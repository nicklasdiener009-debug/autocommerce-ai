import { model } from "@medusajs/framework/utils"
import { ENTRY_KINDS } from "../../../lib/analytics/types"
import { SOURCE_NOTE_CODES } from "../rules"

/**
 * A value an admin entered (product-lifecycle.md section 8.1): a real
 * supplier invoice, shipping cost, payment fee, refund, or the date refunds
 * were checked until. Append-only; a correction is a new row and the newest
 * row per key (`kind`, `store_id`, `order_line_id`) counts. `entered_at`
 * rises strictly per key. No free text; string IDs only, no cross-module
 * foreign keys.
 */
const MeasurementEntry = model
  .define("measurement_entry", {
    id: model.id({ prefix: "ment" }).primaryKey(),
    kind: model.enum([...ENTRY_KINDS]),
    store_id: model.text().nullable(),
    order_id: model.text().nullable(),
    order_line_id: model.text().nullable(),
    /**
     * Non-negative integer minor units as a decimal string; for
     * `refunds_checked_until` an ISO date `YYYY-MM-DD`.
     */
    value: model.text(),
    source_note_code: model.enum([...SOURCE_NOTE_CODES]),
    entered_by: model.text(),
    entered_at: model.dateTime(),
  })
  .indexes([
    { on: ["kind", "store_id", "order_line_id", "entered_at"] },
    { on: ["order_line_id", "kind"] },
  ])

export default MeasurementEntry
