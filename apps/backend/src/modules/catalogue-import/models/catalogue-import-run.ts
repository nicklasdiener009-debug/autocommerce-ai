import { model } from "@medusajs/framework/utils"

/**
 * One catalogue import run and its report (catalogue-import.md section 7).
 * Catalogue data and operator flags only: no customer data, no secrets.
 */
const CatalogueImportRun = model
  .define("catalogue_import_run", {
    id: model.id({ prefix: "cimp" }).primaryKey(),
    source_id: model.text(),
    mode: model.enum(["preview", "apply"]),
    status: model.enum(["completed", "partial", "failed"]),
    started_at: model.dateTime(),
    finished_at: model.dateTime(),
    file_sha256: model.text(),
    counts: model.json(),
    report: model.json(),
  })
  .indexes([{ on: ["source_id", "started_at"] }])

export default CatalogueImportRun
