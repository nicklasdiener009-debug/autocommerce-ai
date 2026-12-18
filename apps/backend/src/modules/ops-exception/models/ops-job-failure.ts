import { model } from "@medusajs/framework/utils"

/** One row per failed run of a scheduled job (AG-015-23); insert-only, pruned by the alert pass. */
const OpsJobFailure = model
  .define("ops_job_failure", {
    id: model.id({ prefix: "opsjf" }).primaryKey(),
    job: model.text(),
    at: model.dateTime(),
  })
  .indexes([{ on: ["job", "at"] }])

export default OpsJobFailure
