import { model } from "@medusajs/framework/utils"
import {
  CONSENT_PURPOSES,
  CONSENT_SOURCES,
  CONSENT_STATUSES,
} from "../../../lib/marketing-ops/types"

/**
 * Marketing consent events, append-only (database triggers); the newest per (store, subject,
 * purpose) wins. `subject_key` is the store-scoped HMAC-SHA256 key of the
 * normalised address (`subjectKey`); the address is never stored.
 * `token_hash` is the hash of the double opt-in token of a `pending` record.
 * There is no order or checkout source: an order is never consent.
 */
const MarketingConsent = model
  .define("marketing_consent", {
    id: model.id({ prefix: "mcons" }).primaryKey(),
    store_id: model.text(),
    subject_key: model.text(),
    purpose: model.enum([...CONSENT_PURPOSES]),
    status: model.enum([...CONSENT_STATUSES]),
    source: model.enum([...CONSENT_SOURCES]),
    token_hash: model.text().nullable(),
    evidence_ref: model.text().nullable(),
    recorded_by: model.text(),
    recorded_at: model.dateTime(),
    /** Made while confirmation mail is mock only (SEC-W2-02); live reads ignore it. */
    simulated: model.boolean().default(false),
  })
  .indexes([{ on: ["store_id", "subject_key", "purpose", "recorded_at"] }])

export default MarketingConsent
