import { model } from "@medusajs/framework/utils"
import { VERIFICATIONS } from "../rules"

/**
 * One applied store price change (commerce-operations.md 7.3). Insert only
 * (database triggers refuse UPDATE, DELETE and TRUNCATE). `prev_history_id`
 * chains the changes of one price: a unique index on the price key and the
 * previous entry lets only one of two concurrent applies append.
 */
const PriceHistory = model
  .define("price_history", {
    id: model.id({ prefix: "phist" }).primaryKey(),
    store_id: model.text(),
    variant_id: model.text(),
    region_id: model.text().nullable(),
    currency: model.text(),
    old_minor: model.number(),
    new_minor: model.number(),
    proposal_id: model.text().unique(),
    prev_history_id: model.text().nullable(),
    applied_by: model.text(),
    applied_at: model.dateTime(),
    policy_version: model.text(),
    approval_id: model.text().nullable(),
    verification: model.enum([...VERIFICATIONS]),
    verified_minor: model.number().nullable(),
  })
  .indexes([{ on: ["store_id", "variant_id", "region_id", "applied_at"] }])

export default PriceHistory
