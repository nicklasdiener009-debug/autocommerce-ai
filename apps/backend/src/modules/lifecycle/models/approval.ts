import { model } from "@medusajs/framework/utils"

/**
 * Approval record (product-lifecycle.md section 4). Created `pending` by
 * `requestApproval`; only `decideApproval` (a signed-in admin user) sets
 * `approved` or `rejected`. Expiry is evaluated on read, never stored.
 */
const Approval = model
  .define("approval", {
    id: model.id({ prefix: "appr" }).primaryKey(),
    subject_type: model.enum([
      "launch",
      "publication",
      "price",
      "campaign",
      "policy",
    ]),
    subject_id: model.text(),
    store_id: model.text().nullable(),
    validation_run_id: model.text().nullable(),
    /** { actor_type: system | admin | agent, actor_id } */
    requested_by: model.json(),
    requested_at: model.dateTime(),
    expires_at: model.dateTime(),
    decision: model
      .enum(["pending", "approved", "rejected", "expired"])
      .default("pending"),
    /** Medusa admin user ID (auth_context.actor_id with actor_type "user"). */
    decided_by: model.text().nullable(),
    decided_at: model.dateTime().nullable(),
    note: model.text().nullable(),
    evidence_snapshot_hash: model.text(),
    consumed_at: model.dateTime().nullable(),
  })
  .indexes([{ on: ["subject_type", "subject_id"] }, { on: ["decision"] }])

export default Approval
