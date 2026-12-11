import { model } from "@medusajs/framework/utils"

/**
 * Conversions as a provider reports them: never internally verified, never
 * causal, never mixed with verified paid orders (contract 8.3). `aggregate`
 * rows are a provider's totals for a date range; `order_claim` rows say a
 * provider claims one order (untrusted; verified against Medusa only when an
 * attribution summary runs). One claim per order and campaign.
 */
const ProviderConversion = model
  .define("marketing_provider_conversion", {
    id: model.id({ prefix: "mpcv" }).primaryKey(),
    store_id: model.text(),
    campaign_id: model.text(),
    channel: model.text(),
    record_type: model.enum(["aggregate", "order_claim"]),
    order_id: model.text().nullable(),
    period_from: model.text().nullable(),
    period_to: model.text().nullable(),
    conversions: model.number(),
    value_minor: model.number(),
    currency: model.text(),
    kind: model.text(),
    source: model.text().default("provider_reported"),
    idempotency_key: model.text(),
    observed_at: model.dateTime(),
  })
  .indexes([
    { on: ["store_id", "idempotency_key"], unique: true },
    { on: ["store_id", "campaign_id"] },
  ])

export default ProviderConversion
