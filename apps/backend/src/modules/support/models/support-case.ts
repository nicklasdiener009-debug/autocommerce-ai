import { model } from "@medusajs/framework/utils"
import {
  CASE_STATUSES,
  IDENTITY_STATES,
  SUPPORT_CATEGORIES,
  SUPPORT_CHANNELS,
  SUPPORT_LANGUAGES,
  SUPPORT_PRIORITIES,
} from "../../../lib/support/types"

/**
 * A support case of one store (commerce-operations.md 5.1). `order_id` is
 * set only by identity verification (5.2), never from text. Written only by
 * the support service; every query filters by `store_id`.
 */
const SupportCase = model
  .define("support_case", {
    id: model.id({ prefix: "scase" }).primaryKey(),
    store_id: model.text(),
    market: model.text().nullable(),
    language: model.enum([...SUPPORT_LANGUAGES]),
    channel: model.enum([...SUPPORT_CHANNELS]),
    category: model.enum([...SUPPORT_CATEGORIES]).nullable(),
    priority: model.enum([...SUPPORT_PRIORITIES]).default("normal"),
    status: model.enum([...CASE_STATUSES]).default("new"),
    order_id: model.text().nullable(),
    identity_state: model.enum([...IDENTITY_STATES]).default("none"),
    identity_failures: model.number().default(0),
    signals: model.json().nullable(),
    confidence: model.text().nullable(),
    classifier_version: model.text().nullable(),
    escalation_reasons: model.json().nullable(),
    assigned_to: model.text().nullable(),
    /** sha256 of the lower-cased sender e-mail; never the address (5.4). */
    sender_email_hash: model.text().nullable(),
    /** Set when an order verifies: null = unknown, false escalates. */
    sender_matches_order: model.boolean().nullable(),
  })
  .indexes([{ on: ["store_id", "status", "created_at"] }])

export default SupportCase
