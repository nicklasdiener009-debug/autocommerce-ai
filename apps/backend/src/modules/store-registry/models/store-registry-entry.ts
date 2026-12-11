import { model } from "@medusajs/framework/utils"
import { STORE_STATUSES } from "../../../lib/store-registry/status"

/**
 * PROMPT-014 extension of PROMPT-007's `store_profile` (commerce-operations.md
 * 9.2): one row per store, keyed by `store_id` = `store_profile.id`. Not a
 * second store table: key, price list, market and locales of
 * the Medusa side stay in `store_profile`. String id, no foreign key.
 */
const StoreRegistryEntry = model
  .define("store_registry_entry", {
    id: model.id({ prefix: "acsreg" }).primaryKey(),
    store_id: model.text().unique(),
    /** The store's sales channel (copied from store_profile once, never changed): the wave 1 store key (contract 2.3). */
    sales_channel_id: model.text().unique(),
    brand: model.text(),
    niche: model.text(),
    status: model.enum([...STORE_STATUSES]).default("draft"),
    markets: model.json(),
    languages: model.json(),
    currencies: model.json(),
    policy_refs: model.json(),
    automation_policy_refs: model.json(),
    storefront_config: model.json(),
    /** Per market: `{blocked_supplier_ids}` for regional routing input. */
    supplier_rules: model.json(),
    /** Canonical registry part of the provisioning spec (idempotent repeats). */
    spec_key: model.text(),
    /** Raised by every change; callers may pass it to refuse a stale write. */
    version: model.number().default(1),
    status_changed_at: model.dateTime(),
  })
  .indexes([{ on: ["status"] }])

export default StoreRegistryEntry
