import { model } from "@medusajs/framework/utils"
import {
  PRIVACY_IDENTITY_STATES,
  PRIVACY_KINDS,
  PRIVACY_STATUSES,
  REJECT_REASONS,
  RESOLUTIONS,
} from "../rules"

/**
 * A privacy request of one store (access, deletion, correction). `details`
 * is untrusted customer text: stored and shown to admins, never executed or
 * logged. `order_id` is set only by a verified order reference and token.
 */
const PrivacyRequest = model
  .define("privacy_request", {
    id: model.id({ prefix: "preq" }).primaryKey(),
    store_id: model.text(),
    kind: model.enum([...PRIVACY_KINDS]),
    status: model.enum([...PRIVACY_STATUSES]).default("received"),
    contact_id: model.text(),
    case_id: model.text().nullable(),
    language: model.enum(["nl", "de", "en"]),
    details: model.text().nullable(),
    identity_state: model.enum([...PRIVACY_IDENTITY_STATES]).default("none"),
    verification_failures: model.number().default(0),
    order_id: model.text().nullable(),
    received_at: model.dateTime(),
    due_at: model.dateTime(),
    export_generated_at: model.dateTime().nullable(),
    resolution: model.enum([...RESOLUTIONS]).nullable(),
    reject_reason: model.enum([...REJECT_REASONS]).nullable(),
    retention_note: model.text().nullable(),
    decided_by: model.text().nullable(),
    decided_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["store_id", "status", "due_at"] },
    { on: ["contact_id"] },
  ])

export default PrivacyRequest
