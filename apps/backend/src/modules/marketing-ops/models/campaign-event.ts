import { model } from "@medusajs/framework/utils"

/**
 * Append-only audit of a campaign: every transition, governance answer,
 * budget version and drift finding, with the actor. No personal data.
 */
const CampaignEvent = model
  .define("marketing_campaign_event", {
    id: model.id({ prefix: "mcev" }).primaryKey(),
    store_id: model.text(),
    campaign_id: model.text(),
    type: model.text(),
    from_status: model.text().nullable(),
    to_status: model.text().nullable(),
    actor_type: model.text(),
    actor_id: model.text(),
    data: model.json(),
  })
  .indexes([{ on: ["campaign_id", "created_at"] }])

export default CampaignEvent
