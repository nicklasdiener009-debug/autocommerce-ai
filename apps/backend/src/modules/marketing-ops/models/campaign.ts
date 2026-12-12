import { model } from "@medusajs/framework/utils"
import { CAMPAIGN_STATES } from "../../../lib/marketing-channels/states"

/**
 * A campaign driving the 8.1 state machine on a mock adapter. `attempts`
 * holds the submission attempts (`planSubmission`), `budget_versions` the
 * governed budget versions with their reservation state (delayed spend), and
 * `governance_seq` the last numbered governance key used
 * (`<provider_key>:attempt:<n>`). `status` changes only through the
 * service's `transition`, conditional on the current status.
 */
const Campaign = model
  .define("marketing_campaign", {
    id: model.id({ prefix: "mcamp" }).primaryKey(),
    store_id: model.text(),
    plan_id: model.text(),
    channel: model.text(),
    market: model.text(),
    name: model.text(),
    status: model.enum([...CAMPAIGN_STATES]).default("draft"),
    version: model.number().default(1),
    provider_key: model.text(),
    external_campaign_ref: model.text().nullable(),
    adapter_id: model.text(),
    kind: model.text().default("simulation"),
    daily_minor: model.number(),
    currency: model.text(),
    start_day: model.text(),
    end_day: model.text(),
    creative_ids: model.json(),
    audience: model.json().nullable(),
    attempts: model.json(),
    governance_seq: model.number().default(0),
    budget_versions: model.json(),
    last_reconcile: model.json().nullable(),
    approval_request_id: model.text().nullable(),
    reviewed_by: model.text().nullable(),
    approved_by: model.text().nullable(),
    approved_at: model.dateTime().nullable(),
    idempotency_key: model.text(),
    created_by: model.text(),
    status_changed_at: model.dateTime(),
  })
  .indexes([
    { on: ["store_id", "idempotency_key"], unique: true },
    { on: ["store_id", "status"] },
    { on: ["provider_key"], unique: true },
  ])

export default Campaign
