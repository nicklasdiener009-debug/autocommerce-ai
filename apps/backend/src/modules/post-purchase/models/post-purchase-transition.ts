import { model } from "@medusajs/framework/utils"

/**
 * Append-only transition history of refund and return requests
 * (commerce-operations.md 4.1: who, when, reason, evidence ref). A database
 * trigger refuses UPDATE, DELETE and TRUNCATE.
 */
const PostPurchaseTransition = model
  .define("post_purchase_transition", {
    id: model.id({ prefix: "pptr" }).primaryKey(),
    subject_type: model.enum(["refund_request", "return_request"]),
    subject_id: model.text(),
    store_id: model.text(),
    from_status: model.text().nullable(),
    to_status: model.text(),
    actor_type: model.enum(["admin", "system", "agent"]),
    actor_id: model.text(),
    reason_code: model.text(),
    evidence_ref: model.text().nullable(),
    at: model.dateTime(),
  })
  .indexes([{ on: ["subject_type", "subject_id", "at"] }])

export default PostPurchaseTransition
