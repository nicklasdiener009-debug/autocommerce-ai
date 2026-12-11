import { model } from "@medusajs/framework/utils"

/**
 * Runtime action approval (commerce-operations.md 6.3, D-040). Bound to the
 * SHA-256 `params_hash` of the exact request and consumed once inside
 * `authorize` (conditional update on `consumed_at IS NULL`). Only an admin
 * user decides. `effect_mode` is stored and must match too, so an approval
 * given for a simulation never authorises a live action.
 */
const ActionApproval = model
  .define("action_approval", {
    id: model.id({ prefix: "gapr" }).primaryKey(),
    action: model.text(),
    effect_mode: model.enum(["live", "simulation"]),
    actor_type: model.enum(["admin", "system", "agent"]),
    actor_id: model.text(),
    store_id: model.text().nullable(),
    resource_type: model.text(),
    resource_id: model.text(),
    params_hash: model.text(),
    /** Redacted canonical copy of the params, for the admin who decides (review M3). */
    params_view: model.json(),
    amount_minor: model.bigNumber().nullable(),
    currency: model.text().nullable(),
    reason_code: model.text(),
    evidence: model.json(),
    expires_at: model.dateTime(),
    decision: model.enum([
      "pending",
      "approved",
      "rejected",
      "revision_requested",
      "cancelled",
      "expired",
    ]),
    decided_by: model.text().nullable(),
    decided_at: model.dateTime().nullable(),
    decision_reason_code: model.text().nullable(),
    consumed_at: model.dateTime().nullable(),
    consumed_by_key: model.text().nullable(),
  })
  .indexes([
    { on: ["decision", "expires_at"] },
    { on: ["store_id"] },
    { on: ["params_hash"] },
  ])

export default ActionApproval
