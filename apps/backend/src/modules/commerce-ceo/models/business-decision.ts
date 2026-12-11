import { model } from "@medusajs/framework/utils"
import {
  DECISION_EXECUTION_STATUSES,
  LABELS,
} from "../../../lib/commerce-ceo/types"

/**
 * A runtime business decision (6.8): trigger, objective version, evidence,
 * alternatives, recommendation, expected impact (estimated), risk,
 * confidence, approval link, execution status and the evaluated outcome.
 * Written only by the commerce_ceo service; no personal data.
 */
const BusinessDecision = model
  .define("business_decision", {
    id: model.id({ prefix: "bdec" }).primaryKey(),
    store_id: model.text(),
    cycle_id: model.text().nullable(),
    agent_id: model.text(),
    idempotency_key: model.text(),
    trigger: model.text(),
    objective_version: model.text(),
    evidence: model.json(),
    alternatives: model.json(),
    recommendation: model.json(),
    expected_impact: model.json(),
    risk: model.enum(["low", "medium", "high"]),
    confidence_bp: model.number(),
    financial_impact_minor: model.bigNumber().nullable(),
    financial_impact_label: model.enum([...LABELS]),
    rules_version: model.text(),
    policy_version: model.text().nullable(),
    approval_id: model.text().nullable(),
    execution_status: model.enum([...DECISION_EXECUTION_STATUSES]),
    outcome: model.json().nullable(),
    outcome_evaluated_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["idempotency_key"], unique: true },
    { on: ["store_id", "created_at"] },
    { on: ["store_id", "agent_id", "trigger"] },
  ])

export default BusinessDecision
