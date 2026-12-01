import { model } from "@medusajs/framework/utils"

/**
 * One supplier variant offer: the latest stock and cost evidence of one
 * (supplier, external variant) (supplier-pipeline.md sections 8 and 9).
 * Medusa IDs are plain strings (ADR-0002: no cross-module foreign keys).
 * Amounts are integer minor units as decimal strings; never floats.
 */
const SupplierOffer = model
  .define("supplier_offer", {
    id: model.id({ prefix: "soffer" }).primaryKey(),
    supplier_id: model.text(),
    external_variant_id: model.text(),
    variant_id: model.text().nullable(),
    product_id: model.text().nullable(),
    // Stock (section 8)
    stock_state: model
      .enum([
        "in_stock",
        "out_of_stock",
        "backordered",
        "preorder",
        "discontinued",
        "unknown",
      ])
      .nullable(),
    stock_quantity: model.number().nullable(),
    stock_source_updated_at: model.dateTime().nullable(),
    stock_source_sequence: model.text().nullable(),
    /** Ordering time used for time-based modes (source, feed or arrival time). */
    stock_order_at: model.dateTime().nullable(),
    stock_observed_at: model.dateTime().nullable(),
    stock_run_id: model.text().nullable(),
    /** Ordering key of the newest observation that set the Medusa level
     * (`unknown` keeps the level, so it can be older than the state). */
    stock_level_sequence: model.text().nullable(),
    stock_level_order_at: model.dateTime().nullable(),
    stock_stale: model.boolean().default(false),
    // Supplier cost (section 9); never a selling price
    cost_currency: model.text().nullable(),
    cost_amount_minor: model.text().nullable(),
    cost_includes_vat: model.boolean().nullable(),
    cost_source_updated_at: model.dateTime().nullable(),
    cost_source_sequence: model.text().nullable(),
    cost_order_at: model.dateTime().nullable(),
    cost_observed_at: model.dateTime().nullable(),
    cost_run_id: model.text().nullable(),
    previous_cost_amount_minor: model.text().nullable(),
    previous_cost_currency: model.text().nullable(),
    cost_status: model
      .enum(["valid", "invalid", "missing", "stale"])
      .nullable(),
    /** First or last operator-accepted cost: reference for drift alerts (AG8-22). */
    cost_baseline_currency: model.text().nullable(),
    cost_baseline_amount_minor: model.text().nullable(),
    rrp_currency: model.text().nullable(),
    rrp_amount_minor: model.text().nullable(),
  })
  .indexes([
    { on: ["supplier_id", "external_variant_id"], unique: true },
    { on: ["supplier_id", "stock_observed_at"] },
    { on: ["supplier_id", "cost_observed_at"] },
    { on: ["variant_id"] },
  ])

export default SupplierOffer
