import { model } from "@medusajs/framework/utils"

/**
 * A supplier cost alert (section 9). A suspicious change is held in
 * `pending` and only becomes the current cost when an operator accepts it.
 */
const SupplierPriceAlert = model
  .define("supplier_price_alert", {
    id: model.id({ prefix: "spalert" }).primaryKey(),
    supplier_id: model.text(),
    offer_id: model.text(),
    external_variant_id: model.text(),
    variant_id: model.text().nullable(),
    type: model.enum([
      "cost_increase",
      "cost_decrease",
      "cost_change_over_threshold",
      "currency_changed",
      "cost_missing",
      "cost_invalid",
      "cost_stale",
    ]),
    status: model.enum(["open", "acknowledged"]).default("open"),
    old_currency: model.text().nullable(),
    old_amount_minor: model.text().nullable(),
    new_currency: model.text().nullable(),
    new_amount_minor: model.text().nullable(),
    change_bp: model.text().nullable(),
    pending: model.json().nullable(),
    code: model.text().nullable(),
    run_id: model.text().nullable(),
    resolution: model
      .enum(["accepted", "rejected", "superseded", "noted"])
      .nullable(),
    acknowledged_at: model.dateTime().nullable(),
    acknowledged_by: model.text().nullable(),
  })
  .indexes([{ on: ["supplier_id", "status"] }, { on: ["offer_id", "status"] }])

export default SupplierPriceAlert
