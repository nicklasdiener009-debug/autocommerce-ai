import { model } from "@medusajs/framework/utils"
import { OBSERVATION_KINDS } from "../rules"

/**
 * A competitor price from an authorised source (commerce-operations.md 7.2:
 * never scraped). Insert only. `kind` says whether the source is a
 * simulation; informational, never an input to apply.
 */
const CompetitorObservation = model
  .define("competitor_observation", {
    id: model.id({ prefix: "pcomp" }).primaryKey(),
    store_id: model.text(),
    variant_id: model.text(),
    source_id: model.text(),
    source_ref: model.text(),
    kind: model.enum([...OBSERVATION_KINDS]),
    price_minor: model.number(),
    currency: model.text(),
    observed_at: model.dateTime(),
    idempotency_key: model.text().unique(),
    recorded_at: model.dateTime(),
  })
  .indexes([{ on: ["store_id", "variant_id", "observed_at"] }])

export default CompetitorObservation
