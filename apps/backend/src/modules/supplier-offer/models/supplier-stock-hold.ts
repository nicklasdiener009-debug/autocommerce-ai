import { model } from "@medusajs/framework/utils"

/**
 * A held supplier stock feed (B130-08, alert `stock_mass_zero`): one sync
 * would have set most of the supplier's in-stock SKUs to zero, so nothing
 * was applied. Counts and a SKU-set fingerprint only: no feed, no PII.
 * At most one hold per supplier is `open` or `acknowledged`.
 */
const SupplierStockHold = model
  .define("supplier_stock_hold", {
    id: model.id({ prefix: "sshold" }).primaryKey(),
    supplier_id: model.text(),
    status: model.enum(["open", "acknowledged", "closed"]).default("open"),
    resolution: model
      .enum(["applied_after_ack", "applied_repeat_feed", "superseded"])
      .nullable(),
    fingerprint: model.text(),
    run_id: model.text(),
    previously_in_stock: model.number(),
    would_zero: model.number(),
    threshold_bp: model.number(),
    min_skus: model.number(),
    acknowledged_at: model.dateTime().nullable(),
    acknowledged_by: model.text().nullable(),
    closed_run_id: model.text().nullable(),
  })
  .indexes([
    {
      name: "IDX_supplier_stock_hold_active_unique",
      on: ["supplier_id"],
      unique: true,
      where: "status IN ('open', 'acknowledged') AND deleted_at IS NULL",
    },
    { on: ["supplier_id", "status"] },
  ])

export default SupplierStockHold
