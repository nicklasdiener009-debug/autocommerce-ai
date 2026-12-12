import { model } from "@medusajs/framework/utils"
import { LOCALISATION_STATUSES } from "../../../lib/store-registry/localisation"

/**
 * Localisation status of one product's text in one store and locale. A
 * missing row reads as `missing`. `content_hash` binds a review to the exact
 * draft that was reviewed.
 */
const LocalisationStatus = model
  .define("localisation_status", {
    id: model.id({ prefix: "acloc" }).primaryKey(),
    store_id: model.text(),
    product_id: model.text(),
    locale: model.text(),
    status: model.enum([...LOCALISATION_STATUSES]),
    content_hash: model.text().nullable(),
    updated_by_type: model.enum(["admin", "system", "agent"]),
    updated_by_id: model.text(),
  })
  .indexes([
    {
      name: "IDX_localisation_status_store_product_locale",
      on: ["store_id", "product_id", "locale"],
      unique: true,
      where: "deleted_at IS NULL",
    },
    { on: ["store_id", "status"] },
  ])

export default LocalisationStatus
