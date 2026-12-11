import { model } from "@medusajs/framework/utils"
import {
  KNOWLEDGE_STATUSES,
  SUPPORT_LANGUAGES,
} from "../../../lib/support/types"

/**
 * Versioned knowledge (5.3). `store_id` null = all stores. Each language
 * version is its own item with its own approval. Unique on
 * (key, store_id, market, language, version) with nulls compared equal: the
 * migration adds that index on coalesced columns.
 */
const KnowledgeItem = model
  .define("knowledge_item", {
    id: model.id({ prefix: "kitem" }).primaryKey(),
    key: model.text(),
    store_id: model.text().nullable(),
    market: model.text().nullable(),
    language: model.enum([...SUPPORT_LANGUAGES]),
    version: model.number(),
    status: model.enum([...KNOWLEDGE_STATUSES]).default("draft"),
    body: model.text(),
    source: model.text(),
    owner: model.text(),
    effective_from: model.dateTime(),
    review_by: model.dateTime().nullable(),
    approved_by: model.text().nullable(),
    approved_at: model.dateTime().nullable(),
    retired_by: model.text().nullable(),
    retired_at: model.dateTime().nullable(),
  })
  .indexes([{ on: ["key", "language", "status"] }])

export default KnowledgeItem
