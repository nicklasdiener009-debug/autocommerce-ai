import { model } from "@medusajs/framework/utils"

/**
 * One storefront (product-lifecycle.md section 7.2): its sales channel, the
 * publishable key linked to that channel only, and its `override` price list
 * whose single rule is `sales_channel_id = [the channel]`. Written only
 * through the store_launch service; `publication_enabled` starts false and
 * only a signed-in admin user changes it. String IDs, no foreign keys.
 */
const StoreProfile = model.define("store_profile", {
  id: model.id({ prefix: "acstore" }).primaryKey(),
  sales_channel_id: model.text().unique(),
  publishable_key_id: model.text().unique(),
  price_list_id: model.text().unique(),
  market: model.enum(["nl", "de"]),
  currency: model.enum(["eur"]).default("eur"),
  locales: model.json(),
  storefront_url: model.text(),
  publication_enabled: model.boolean().default(false),
  // Who last switched publication on or off, and when (S-05, AG-007-15).
  publication_enabled_by: model.text().nullable(),
  publication_enabled_at: model.dateTime().nullable(),
  restart_required: model.boolean().default(true),
  // PROMPT-008 contract 8.1 (D-033 item 2): counting carts and checkout
  // starts in this store; off by default, only a signed-in admin turns it on.
  measurement_cart_counts_enabled: model.boolean().default(false),
})

export default StoreProfile
