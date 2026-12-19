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
  /** G5 (B124-07): orders whose e-mail was anonymised after the fiscal period. */
  order_emails_anonymised: model.number().default(0),
  /** B170-01 (L6): Stripe dead-letter bodies redacted after their window. */
  webhook_letters_redacted: model.number().default(0),
  failed_steps: model.number().default(0),
})

export default RetentionRun
