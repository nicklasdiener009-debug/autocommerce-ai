import { model } from "@medusajs/framework/utils"
import { PROPOSAL_SOURCES, PROPOSAL_STATUSES } from "../rules"

/**
 * A reviewed price change for one store price (commerce-operations.md 7.3):
 * store, variant, optional region rule, EUR. `current_minor` is the store
 * price the proposal expects at apply time (optimistic concurrency);
 * `inputs` keeps the cost model, rule set and evidence it was checked with.
 * Status changes only through the module service's conditional updates.
 */
const PriceProposal = model
  .define("price_proposal", {
    id: model.id({ prefix: "pprop" }).primaryKey(),
    store_id: model.text(),
    variant_id: model.text(),
    region_id: model.text().nullable(),
    currency: model.text(),
    market: model.text(),
    current_minor: model.number(),
    proposed_minor: model.number(),
    source: model.enum([...PROPOSAL_SOURCES]),
    reason_code: model.text(),
    status: model.enum([...PROPOSAL_STATUSES]).default("proposed"),
    preview: model.json(),
    inputs: model.json(),
    cost_observed_at: model.dateTime(),
    rollback_of_history_id: model.text().nullable(),
    idempotency_key: model.text().unique(),
    created_by: model.text(),
    decided_by: model.text().nullable(),
    decided_at: model.dateTime().nullable(),
    policy_version: model.text().nullable(),
    approval_id: model.text().nullable(),
    conflict_minor: model.number().nullable(),
    /**
     * Last governance attempt (0 = none yet): key `price.apply:<id>:<n>`
     * (contract 6.1). Every apply takes a new number before it authorizes.
     */
    apply_attempt: model.number().default(0),
    /** Admin whose governed attempt claimed the proposal. */
    claimed_by: model.text().nullable(),
  })
  .indexes([
    { on: ["store_id", "status"] },
    { on: ["store_id", "variant_id", "region_id"] },
  ])

export default PriceProposal
