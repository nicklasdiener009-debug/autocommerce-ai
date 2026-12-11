import { model } from "@medusajs/framework/utils"

/**
 * A stored `allow` of `authorize`, keyed by its idempotency key (6.1: only
 * allow decisions are stored; a repeat call with the same key returns that
 * allow, with the same reservations and consumed approval, and changes
 * nothing). Deny and require_approval are not stored and are evaluated again
 * next time. No params or personal data: only the request hash and ids.
 */
const AuthorizationDecision = model
  .define("authorization_decision", {
    id: model.id({ prefix: "gdec" }).primaryKey(),
    idempotency_key: model.text(),
    request_hash: model.text(),
    action: model.text(),
    actor_type: model.enum(["admin", "system", "agent"]),
    actor_id: model.text(),
    store_id: model.text().nullable(),
    reasons: model.json(),
    level: model.number().nullable(),
    setting_id: model.text().nullable(),
    approval_id: model.text().nullable(),
    reservation_ids: model.json(),
    policy_version: model.text(),
    decided_at: model.dateTime(),
  })
  .indexes([
    { on: ["idempotency_key"], unique: true },
    { on: ["action", "decided_at"] },
  ])

export default AuthorizationDecision
