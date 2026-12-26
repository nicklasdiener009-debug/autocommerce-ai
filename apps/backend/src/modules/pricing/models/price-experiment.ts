import { model } from "@medusajs/framework/utils"
import { EXPERIMENT_METRICS, EXPERIMENT_STATUSES } from "../rules"

/**
 * A price experiment design (commerce-operations.md 7.3): a record only.
 * There is no running state in v1; starting one needs an approved decision,
 * which does not exist yet, so the start route always refuses.
 */
const PriceExperiment = model
  .define("price_experiment", {
    id: model.id({ prefix: "pexp" }).primaryKey(),
    store_id: model.text(),
    variant_id: model.text(),
    name: model.text(),
    metric: model.enum([...EXPERIMENT_METRICS]),
    arms: model.json(),
    design: model.json().default({}),
    status: model.enum([...EXPERIMENT_STATUSES]).default("design"),
    created_by: model.text(),
    cancelled_by: model.text().nullable(),
  })
  .indexes([{ on: ["store_id", "status"] }])

export default PriceExperiment
