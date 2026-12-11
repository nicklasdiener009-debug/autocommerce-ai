import { model } from "@medusajs/framework/utils"

/**
 * One validation run of a link (product-lifecycle.md section 7.1). Written
 * `pending`, finished once and expired at most once, only by the service.
 * `expired` is never a stored status: a run with `expired_at` reads as
 * expired. String IDs only, no cross-module foreign keys.
 */
const ValidationRun = model
  .define("validation_run", {
    id: model.id({ prefix: "vrun" }).primaryKey(),
    link_id: model.text(),
    product_id: model.text(),
    store_id: model.text().nullable(),
    rule_version: model.text(),
    status: model
      .enum([
        "pending",
        "passed",
        "passed_with_warnings",
        "failed",
        "blocked",
        "requires_owner_approval",
      ])
      .default("pending"),
    started_at: model.dateTime(),
    finished_at: model.dateTime().nullable(),
    input_hash: model.text().nullable(),
    dependencies: model.json().nullable(),
    expired_at: model.dateTime().nullable(),
    expired_reason: model.text().nullable(),
  })
  .indexes([{ on: ["link_id", "finished_at"] }])

export default ValidationRun
