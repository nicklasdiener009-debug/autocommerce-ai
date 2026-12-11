import { model } from "@medusajs/framework/utils"

/** Append-only history of supplier order status changes (who, when, why, evidence). */
const SupplierOrderTransition = model
  .define("supplier_order_transition", {
    id: model.id({ prefix: "sutr" }).primaryKey(),
    supplier_order_id: model.text(),
    from_status: model.text().nullable(),
    to_status: model.text(),
    actor_type: model.enum(["admin", "system", "agent"]),
    actor_id: model.text(),
    reason_code: model.text(),
    evidence_ref: model.text().nullable(),
    at: model.dateTime(),
  })
  .indexes([{ on: ["supplier_order_id", "at"] }])

export default SupplierOrderTransition
