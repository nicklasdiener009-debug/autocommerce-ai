import { model } from "@medusajs/framework/utils"
import { SOURCE_NOTE_CODES } from "../rules"

/**
 * One order refund entered through `refund-split-v1` (commerce-operations.md
 * 4.7.1): the order's cumulative refund on its lines, VAT included. The
 * per-line `refund_minor` entries written with it are the values the report
 * reads; this row keeps the order total for the precondition and the
 * idempotency key (unique per store), so a replay or a late retry never
 * writes again. Append-only. Shipping refunds (4.7.2) are kept on the
 * same row, with one `refund_minor` entry per shipping method.
 */
const MeasurementOrderRefund = model
  .define("measurement_order_refund", {
    id: model.id({ prefix: "mordref" }).primaryKey(),
    store_id: model.text(),
    order_id: model.text(),
    gross_refund_minor: model.text(),
    /**
     * 4.7.2 (PROPOSED): the order's cumulative shipping refund, VAT
     * included; null when this request left it unchanged.
     */
    shipping_refund_minor: model.text().nullable(),
    idempotency_key: model.text(),
    /** sha256 of the request fields, to tell a replay from a reused key. */
    request_hash: model.text(),
    source_note_code: model.enum([...SOURCE_NOTE_CODES]),
    entered_by: model.text(),
    entered_at: model.dateTime(),
  })
  .indexes([
    { on: ["store_id", "idempotency_key"], unique: true },
    { on: ["store_id", "order_id", "entered_at"] },
  ])

export default MeasurementOrderRefund
