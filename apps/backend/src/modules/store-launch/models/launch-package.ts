import { model } from "@medusajs/framework/utils"

/**
 * Launch package (state 6, product-lifecycle.md section 7.2), per link and
 * store, append-only. Wave 2 writes it; this task only creates the table.
 */
const LaunchPackage = model
  .define("launch_package", {
    id: model.id({ prefix: "lpkg" }).primaryKey(),
    link_id: model.text(),
    product_id: model.text(),
    store_id: model.text(),
    validation_run_id: model.text(),
    /** PackagePrice[]: per variant and market, with margin_bp. */
    prices: model.json(),
    catalogue_hash: model.text(),
    /** ReadinessResult[] */
    readiness: model.json(),
    evidence_hash: model.text(),
    created_by: model.text(),
  })
  .indexes([{ on: ["link_id", "store_id"] }])

export default LaunchPackage
