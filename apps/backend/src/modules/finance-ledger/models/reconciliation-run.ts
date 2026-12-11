import { model } from "@medusajs/framework/utils"

/** One reconciliation run over a store and period (commerce-operations.md 4.7). Insert only. */
const ReconciliationRun = model
  .define("reconciliation_run", {
    id: model.id({ prefix: "recrun" }).primaryKey(),
    store_id: model.text(),
    period_from: model.dateTime(),
    period_to: model.dateTime(),
    started_at: model.dateTime(),
    finished_at: model.dateTime(),
    rule_version: model.text(),
    summary: model.json(),
    created_by: model.text(),
  })
  .indexes([{ on: ["store_id", "started_at"] }])

export default ReconciliationRun
