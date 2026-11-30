import { model } from "@medusajs/framework/utils"

/**
 * One supplier cost change (section 9): written only when the cost or the
 * currency changes, never per observation. Every row is kept.
 */
const SupplierCostHistory = model
  .define("supplier_cost_history", {
    id: model.id({ prefix: "scost" }).primaryKey(),
    supplier_id: model.text(),
    offer_id: model.text(),
    external_variant_id: model.text(),
    old_currency: model.text().nullable(),
    old_amount_minor: model.text().nullable(),
    new_currency: model.text(),
    new_amount_minor: model.text(),
    /** Integer basis points as a decimal string (bounded only by amounts). */
    change_bp: model.text().nullable(),
    cost_includes_vat: model.boolean(),
    source_updated_at: model.dateTime().nullable(),
    source_sequence: model.text().nullable(),
    run_id: model.text(),
    reason: model.enum(["run", "accepted"]),
  })
  .indexes([
    { on: ["offer_id", "created_at"] },
    { on: ["supplier_id", "created_at"] },
  ])

export default SupplierCostHistory
