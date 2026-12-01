import { model } from "@medusajs/framework/utils"

/**
 * Reliability events written by the orchestrator only from what happened
 * (supplier-pipeline.md section 12). Metrics are computed from these and runs.
 */
const SupplierSyncEvent = model
  .define("supplier_sync_event", {
    id: model.id({ prefix: "ssevt" }).primaryKey(),
    supplier_id: model.text(),
    run_id: model.text(),
    domain: model.enum(["catalogue", "stock", "cost"]),
    type: model.enum([
      "run_succeeded",
      "run_partial",
      "run_failed",
      "auth_failed",
      "rate_limited",
      "timeout",
      "unavailable",
      "invalid_response",
      "stale_feed",
    ]),
    /** Short reason code (e.g. `abandoned`, `auth_secret_missing`). */
    code: model.text().nullable(),
    occurred_at: model.dateTime(),
  })
  .indexes([{ on: ["supplier_id", "occurred_at"] }])

export default SupplierSyncEvent
