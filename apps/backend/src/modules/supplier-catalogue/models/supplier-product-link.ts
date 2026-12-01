import { model } from "@medusajs/framework/utils"

/**
 * Identity of one supplier product (supplier-pipeline.md section 7.1): one
 * row per (supplier_id, external_product_id). Links to the Medusa product by
 * string ID only (ADR-0002). Holds source data Medusa has no place for
 * (brand, attributes, identifiers, provenance), never a copy of the catalogue.
 */
const SupplierProductLink = model
  .define("supplier_product_link", {
    id: model.id({ prefix: "splink" }).primaryKey(),
    supplier_id: model.text(),
    external_product_id: model.text(),
    /** Medusa product, once created. */
    product_id: model.text().nullable(),
    /** [{ external_variant_id, variant_id?, sku?, gtin? }] */
    variants: model.json(),
    /** sha256 of the normalised catalogue-relevant record (no-op detection). */
    content_hash: model.text().nullable(),
    /** FieldGroup -> FieldProvenance (+ catalogue_import_run_id) of the applied values. */
    provenance: model.json(),
    /** Normalised source data: brand, manufacturer, category_ref, attributes, shipping, variant identifiers. */
    data: model.json(),
    last_run_id: model.text(),
    last_catalogue_import_run_id: model.text().nullable(),
    /** applied | no_change | needs_confirmation | blocked | failed | quarantined | preview */
    last_result: model.text(),
    last_seen_at: model.dateTime(),
    source_updated_at: model.dateTime().nullable(),
    /** Latest quarantine codes, or null. */
    quarantine: model.json().nullable(),
  })
  .indexes([
    { on: ["supplier_id", "external_product_id"], unique: true },
    { on: ["product_id"] },
  ])

export default SupplierProductLink
