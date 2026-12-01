import { model } from "@medusajs/framework/utils"

/**
 * One research score (section 5.2). Append-only: the research service never
 * updates or deletes a score; the latest by `computed_at` is current. `total`
 * is an integer 0..10000 (basis points), a research score, not a demand
 * forecast. `inputs` holds the product data the score was computed from.
 */
const ResearchScore = model
  .define("research_score", {
    id: model.id({ prefix: "rscore" }).primaryKey(),
    candidate_id: model.text(),
    scoring_version: model.text(),
    inputs: model.json(),
    weights: model.json(),
    components: model.json(),
    total: model.number(),
    confidence: model.enum(["high", "medium", "low"]),
    missing: model.json(),
    disqualifiers: model.json(),
    reasons: model.json(),
    computed_at: model.dateTime(),
  })
  .indexes([{ on: ["candidate_id", "computed_at"] }])

export default ResearchScore
