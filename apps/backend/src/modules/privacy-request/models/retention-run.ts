import { model } from "@medusajs/framework/utils"

/**
 * One row per data-retention job run (docs/operations/data-retention.md):
 * mode, counts and the number of failed steps. Counts only, never values.
 */
const RetentionRun = model.define("retention_run", {
  id: model.id({ prefix: "rrun" }).primaryKey(),
  mode: model.enum(["dry", "on"]),
  contacts_erased: model.number().default(0),
  support_messages_redacted: model.number().default(0),
  privacy_details_cleared: model.number().default(0),
  failed_steps: model.number().default(0),
})

export default RetentionRun
