import { model } from "@medusajs/framework/utils"

/**
 * Verified Stripe events that were accepted but not acted on (orphaned,
 * amount or binding mismatch, downstream failure), kept so an admin can
 * replay them (B167-03). The primary key is the Stripe event ID, so storing is
 * idempotent. Only events whose signature was verified are ever stored.
 * `raw_body` holds the exact payload Stripe sent (needed to re-sign it for the
 * replay); it can contain customer data: never log it, never return it.
 */
const StripeDeadLetter = model.define("stripe_dead_letter", {
  id: model.text().primaryKey(),
  event_type: model.text(),
  reason: model.text(),
  /** payment session id (checkout events) or payment intent id (disputes) */
  related_ref: model.text().nullable(),
  raw_body: model.text(),
  status: model.text().default("pending"),
  attempts: model.number().default(0),
  last_error: model.text().nullable(),
  /** token of the replay that holds the `replaying` claim (IR-206) */
  replay_token: model.text().nullable(),
  /** that replay also holds the Stripe event claim (processed_stripe_event) */
  event_claimed_by_replay: model.boolean().default(false),
})

export default StripeDeadLetter
