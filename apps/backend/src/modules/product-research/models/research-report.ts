import { model } from "@medusajs/framework/utils"

/** A stored research report (section 5.2): JSON body, rendered by the admin route. */
const ResearchReport = model
  .define("research_report", {
    id: model.id({ prefix: "rrep" }).primaryKey(),
    scoring_version: model.text(),
    generated_at: model.dateTime(),
    candidate_ids: model.json(),
    body_json: model.json(),
    // Who created the report (RS-L3).
    actor_type: model.text().nullable(),
    actor_id: model.text().nullable(),
  })
  .indexes([{ on: ["generated_at"] }])

export default ResearchReport
