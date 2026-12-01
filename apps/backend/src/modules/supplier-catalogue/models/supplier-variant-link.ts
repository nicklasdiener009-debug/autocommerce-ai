import { model } from "@medusajs/framework/utils"

/**
 * Indexed variant identity (supplier-pipeline.md section 7.1 rule 3): one row
 * per (supplier_id, external_variant_id). Used for stock/cost lookups
 * (AG-004-05) and for cross-supplier match candidates (GTIN, brand + MPN).
 */
const SupplierVariantLink = model
  .define("supplier_variant_link", {
    id: model.id({ prefix: "spvar" }).primaryKey(),
    supplier_id: model.text(),
    external_variant_id: model.text(),
    link_id: model.text(),
    external_product_id: model.text(),
    product_id: model.text().nullable(),
    variant_id: model.text().nullable(),
    sku: model.text().nullable(),
    /** Valid GTIN as 14 digits; invalid GTINs are never stored here. */
    gtin14: model.text().nullable(),
    /** Folded `brand|mpn`, or null. */
    brand_mpn: model.text().nullable(),
  })
  .indexes([
    { on: ["supplier_id", "external_variant_id"], unique: true },
    { on: ["link_id"] },
    { on: ["gtin14"] },
    { on: ["brand_mpn"] },
  ])

export default SupplierVariantLink
