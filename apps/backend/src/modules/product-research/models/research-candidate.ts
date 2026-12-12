import { model } from "@medusajs/framework/utils"

/**
 * One research candidate per supplier product link (product-lifecycle.md
 * section 5.2). References are string IDs only (ADR-0002). A duplicate keeps
 * its own row with `duplicate_of` set: candidates are never merged.
 */
const ResearchCandidate = model
  .define("research_candidate", {
    id: model.id({ prefix: "rcand" }).primaryKey(),
    link_id: model.text(),
    product_id: model.text(),
    supplier_id: model.text(),
    status: model
      .enum(["candidate", "evaluated", "disqualified", "archived"])
      .default("candidate"),
    duplicate_of: model.text().nullable(),
    created_from_run_id: model.text().nullable(),
    // Who created or last changed the candidate (RS-L3).
    actor_type: model.text().nullable(),
    actor_id: model.text().nullable(),
  })
  .indexes([
    { on: ["link_id"], unique: true },
    { on: ["status"] },
    { on: ["supplier_id"] },
  ])

export default ResearchCandidate
