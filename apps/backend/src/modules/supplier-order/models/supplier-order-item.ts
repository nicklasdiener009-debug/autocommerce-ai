import { model } from "@medusajs/framework/utils"

/** One customer order line as sent to the supplier (exact variant, never a substitute). */
const SupplierOrderItem = model
  .define("supplier_order_item", {
    id: model.id({ prefix: "suoit" }).primaryKey(),
    supplier_order_id: model.text(),
    order_line_id: model.text(),
    variant_id: model.text(),
    supplier_variant_ref: model.text(),
    quantity: model.number(),
    expected_cost_minor: model.number(),
  })
  .indexes([{ on: ["supplier_order_id", "order_line_id"], unique: true }])

export default SupplierOrderItem
