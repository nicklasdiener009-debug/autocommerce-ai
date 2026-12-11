import { model } from "@medusajs/framework/utils"

/**
 * Optimisation recommendations and experiment designs, stored as proposals
 * only (brief deliverable 6): nothing reads this table to act.
 */
const MarketingProposal = model
  .define("marketing_proposal", {
    id: model.id({ prefix: "mprop" }).primaryKey(),
    store_id: model.text(),
    plan_id: model.text(),
    campaign_id: model.text().nullable(),
    type: model.enum(["recommendation", "experiment"]),
    body: model.json(),
    status: model.text().default("proposal"),
    created_by: model.text(),
  })
  .indexes([{ on: ["store_id", "plan_id"] }])

export default MarketingProposal
