import { model } from "@medusajs/framework/utils"

/**
 * One deterministic risk screening result (commerce-operations.md 4.8).
 * Stores reason codes and the checked numeric facts only, no personal data.
 * Unique per store, order, rule version and facts hash: the same facts give
 * the same row.
 */
const RiskAssessment = model
  .define("risk_assessment", {
    id: model.id({ prefix: "pprisk" }).primaryKey(),
    store_id: model.text(),
    order_id: model.text(),
    rule_version: model.text(),
    score: model.number(),
    level: model.enum(["low", "medium", "high"]),
    decision: model.enum(["pass", "risk_review"]),
    reasons: model.json(),
    facts: model.json(),
    facts_hash: model.text(),
    idempotency_key: model.text(),
    exception_id: model.text().nullable(),
    assessed_by_type: model.enum(["admin", "system", "agent"]),
    assessed_by_id: model.text(),
    assessed_at: model.dateTime(),
  })
  .indexes([
    {
      name: "IDX_risk_assessment_idempotency_key",
      on: ["idempotency_key"],
      unique: true,
      where: "deleted_at IS NULL",
    },
    { on: ["store_id", "order_id"] },
  ])

export default RiskAssessment
