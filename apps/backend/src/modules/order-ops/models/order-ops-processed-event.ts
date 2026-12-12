import { model } from "@medusajs/framework/utils"

/**
 * Consumer dedupe marker (commerce-operations.md 2.4): inserted in the same
 * transaction as the consumer's effect, unique on (event_id, consumer).
 */
const OrderOpsProcessedEvent = model
  .define("order_ops_processed_event", {
    id: model.id({ prefix: "ordpe" }).primaryKey(),
    event_id: model.text(),
    consumer: model.text(),
    processed_at: model.dateTime(),
  })
  .indexes([{ on: ["event_id", "consumer"], unique: true }])

export default OrderOpsProcessedEvent
