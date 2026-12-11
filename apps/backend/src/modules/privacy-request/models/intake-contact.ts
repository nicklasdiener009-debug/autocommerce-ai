import { model } from "@medusajs/framework/utils"
import { ACK_STATUSES } from "../rules"

/**
 * The reply address a customer left on the storefront contact form, kept
 * apart from the support case (which holds no e-mail address) so a privacy
 * request can list, correct or erase it. `email_hash` is an HMAC of the
 * normalised address (rate limit and matching without reading the address).
 * Erasure sets `email` and `email_hash` to null and stamps `erased_at`.
 * Never logged, never in events.
 */
const IntakeContact = model
  .define("intake_contact", {
    id: model.id({ prefix: "icon" }).primaryKey(),
    store_id: model.text(),
    case_id: model.text(),
    email: model.text().nullable(),
    email_hash: model.text().nullable(),
    language: model.enum(["nl", "de", "en"]),
    ack_status: model.enum([...ACK_STATUSES]).default("pending"),
    ack_reason: model.text().nullable(),
    erased_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["store_id", "email_hash"] },
    { on: ["case_id"], unique: true },
  ])

export default IntakeContact
