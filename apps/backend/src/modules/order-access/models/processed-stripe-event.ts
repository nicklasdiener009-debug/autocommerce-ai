import { model } from "@medusajs/framework/utils"

/**
 * Stripe event IDs that the webhook middleware accepted. The primary key is
 * the Stripe event ID, so a second insert of the same ID fails atomically:
 * that is the idempotency guarantee for duplicate and concurrent deliveries.
 */
const ProcessedStripeEvent = model.define("processed_stripe_event", {
  id: model.text().primaryKey(),
  event_type: model.text(),
})

export default ProcessedStripeEvent
