import { model } from "@medusajs/framework/utils"

/**
 * One check outcome of a finished run. Append-only, written in the same
 * transaction as the run is finished. A check appears once per run.
 */
const ValidationResult = model
  .define("validation_result", {
    id: model.id({ prefix: "vres" }).primaryKey(),
    run_id: model.text(),
    check_id: model.text(),
    stage: model.number(),
    mandatory: model.boolean(),
    status: model.enum([
      "passed",
      "passed_with_warnings",
      "failed",
      "blocked",
      "requires_owner_approval",
    ]),
    evidence: model.enum([
      "verified",
      "supplier_reported",
      "estimated",
      "assumed",
      "unknown",
      "ai_suggested",
    ]),
    details: model.json(),
    message: model.text(),
  })
  .indexes([{ on: ["run_id", "check_id"], unique: true }])

export default ValidationResult
