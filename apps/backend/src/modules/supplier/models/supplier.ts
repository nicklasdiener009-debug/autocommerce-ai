import { model } from "@medusajs/framework/utils"

/**
 * One supplier of the registry (supplier-pipeline.md section 3). Configuration
 * only: secrets are stored as `*_ref` environment variable NAMES, never values.
 * The id is chosen by the operator, is also the catalogue source id and never
 * changes after create.
 */
const Supplier = model
  .define("supplier", {
    id: model.text().primaryKey(),
    name: model.text(),
    integration_type: model.enum([
      "csv_feed",
      "json_feed",
      "xml_feed",
      "rest_api",
    ]),
    status: model
      .enum(["configured", "active", "paused", "failing", "disabled"])
      .default("configured"),
    external_account_ref: model.text().nullable(),
    feed: model.json(),
    auth: model.json(),
    markets: model.json(),
    currencies: model.json(),
    categories: model.json(),
    capabilities: model.json(),
    mapping: model.json(),
    rate_limit: model.json(),
    schedule: model.json(),
    health: model
      .enum(["healthy", "degraded", "failing", "unknown"])
      .default("unknown"),
    last_attempted_sync_at: model.json(),
    last_successful_sync_at: model.json(),
  })
  .indexes([{ on: ["status"] }])

export default Supplier
