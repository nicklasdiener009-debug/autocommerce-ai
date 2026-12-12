import { model } from "@medusajs/framework/utils"
import { CREATIVE_STATUSES } from "../../../lib/marketing-ops/types"

/**
 * An ad or e-mail creative with provenance (brief deliverable 4): the product
 * facts it was checked against (`source_facts`, `facts_hash`), who drafted it
 * and how (`origin`), the claim check result and who approved it. A creative
 * whose check has a blocker cannot be approved.
 */
const Creative = model
  .define("marketing_creative", {
    id: model.id({ prefix: "mcre" }).primaryKey(),
    store_id: model.text(),
    plan_id: model.text(),
    product_id: model.text(),
    channel: model.text(),
    locale: model.text(),
    headline: model.text(),
    body: model.text(),
    claims: model.json(),
    origin: model.enum(["human", "ai_suggested"]),
    drafted_by_type: model.text(),
    drafted_by_id: model.text(),
    source_facts: model.json(),
    facts_hash: model.text(),
    check: model.json(),
    status: model.enum([...CREATIVE_STATUSES]).default("draft"),
    decided_by: model.text().nullable(),
    decided_at: model.dateTime().nullable(),
  })
  .indexes([{ on: ["store_id", "plan_id"] }])

export default Creative
