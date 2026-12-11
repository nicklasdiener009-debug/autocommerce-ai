import { model } from "@medusajs/framework/utils"

/** How many units of one supplier order item travel in one shipment. */
const ShipmentItem = model
  .define("shipment_item", {
    id: model.id({ prefix: "shpit" }).primaryKey(),
    shipment_id: model.text(),
    supplier_order_item_id: model.text(),
    quantity: model.number(),
  })
  .indexes([
    { on: ["shipment_id", "supplier_order_item_id"], unique: true },
    { on: ["supplier_order_item_id"] },
  ])

export default ShipmentItem
