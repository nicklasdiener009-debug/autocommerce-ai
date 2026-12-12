import { model } from "@medusajs/framework/utils"

/** Append-only history of order_ops status changes (who, when, reason, evidence). */
const OrderOpsTransition = model
  .define("order_ops_transition", {
    id: model.id({ prefix: "ordtr" }).primaryKey(),
    order_ops_id: model.text(),
    order_id: model.text(),
    from_status: model.text().nullable(),
    to_status: model.text(),
    actor_type: model.enum(["admin", "system", "agent"]),
    actor_id: model.text(),
    reason_code: model.text(),
    evidence_ref: model.text().nullable(),
    at: model.dateTime(),
  })
  .indexes([{ on: ["order_id", "at"], where: "deleted_at IS NULL" }])

export default OrderOpsTransition
