import { model } from "@medusajs/framework/utils"
import { PROPOSAL_STATUSES } from "../../../lib/commerce-ceo/types"

/**
 * What one evaluated decision taught (6.8, brief deliverable 5). A
 * suggested rule change is only a proposal: an admin user accepts (with an
 * owner D-number) or rejects it, and accepting changes no rule by itself.
 */
const LearningRecord = model
  .define("learning_record", {
    id: model.id({ prefix: "blrn" }).primaryKey(),
    store_id: model.text(),
    decision_id: model.text(),
    agent_id: model.text(),
    rule_id: model.text(),
    outcome_met: model.boolean().nullable(),
    observation: model.json(),
    suggested_change: model.json().nullable(),
    proposal_status: model.enum([...PROPOSAL_STATUSES]).default("none"),
    decided_by: model.text().nullable(),
    decided_at: model.dateTime().nullable(),
    decision_ref: model.text().nullable(),
  })
  .indexes([
    { on: ["decision_id"], unique: true },
    { on: ["store_id", "rule_id", "created_at"] },
  ])

export default LearningRecord
