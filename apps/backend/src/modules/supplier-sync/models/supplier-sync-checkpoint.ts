import { model } from "@medusajs/framework/utils"

/**
 * Last fully applied page per (supplier, domain) (supplier-pipeline.md
 * section 11). Recovery resumes from it.
 */
const SupplierSyncCheckpoint = model
  .define("supplier_sync_checkpoint", {
    id: model.id({ prefix: "sscp" }).primaryKey(),
    supplier_id: model.text(),
    domain: model.enum(["catalogue", "stock", "cost"]),
    cursor: model.text().nullable(),
    since: model.text().nullable(),
    sequence: model.text().nullable(),
    run_id: model.text(),
  })
  .indexes([{ on: ["supplier_id", "domain"], unique: true }])

export default SupplierSyncCheckpoint
