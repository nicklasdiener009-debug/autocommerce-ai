import { model } from "@medusajs/framework/utils"
import {
  MESSAGE_DIRECTIONS,
  SUPPORT_LANGUAGES,
} from "../../../lib/support/types"

/**
 * A message of a case (5.1). `body` of an inbound message is untrusted
 * customer text: stored, shown to admins, never executed, logged or copied
 * into a draft. Drafts carry their template, evidence refs and tool calls;
 * the body never changes after insert (except privacy redaction of
 * inbound bodies, redactInbound, and erasure: eraseRequester redacts drafts
 * and anonymises approved replies); approval or rejection is recorded once.
 */
const SupportMessage = model
  .define("support_message", {
    id: model.id({ prefix: "smsg" }).primaryKey(),
    case_id: model.text(),
    store_id: model.text(),
    direction: model.enum([...MESSAGE_DIRECTIONS]),
    body: model.text(),
    language: model.enum([...SUPPORT_LANGUAGES]),
    created_by: model.text(),
    template_id: model.text().nullable(),
    evidence_refs: model.json().nullable(),
    tools_used: model.json().nullable(),
    approved_by: model.text().nullable(),
    approved_at: model.dateTime().nullable(),
    rejected_by: model.text().nullable(),
    rejected_at: model.dateTime().nullable(),
    reject_reason: model.text().nullable(),
  })
  .indexes([{ on: ["case_id", "created_at"] }])

export default SupportMessage
