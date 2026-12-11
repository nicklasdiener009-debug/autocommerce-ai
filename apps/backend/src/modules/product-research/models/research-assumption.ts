import { model } from "@medusajs/framework/utils"

/**
 * An operator-entered assumption (evidence class `assumed`, section 5.2):
 * who and when are always recorded. Kept forever; the latest per key wins.
 */
const ResearchAssumption = model
  .define("research_assumption", {
    id: model.id({ prefix: "rassum" }).primaryKey(),
    candidate_id: model.text(),
    key: model.text(),
    value: model.text(),
    unit: model.text().nullable(),
    entered_by: model.text(),
    entered_at: model.dateTime(),
    note: model.text().nullable(),
  })
  .indexes([{ on: ["candidate_id", "key"] }])

export default ResearchAssumption
