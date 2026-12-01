import { model } from "@medusajs/framework/utils"

/**
 * Deterministic data quality score per supplier product link
 * (supplier-pipeline.md section 12). Read-only information: it never
 * publishes, unpublishes or reorders anything.
 */
const ProductQualityScore = model
  .define("product_quality_score", {
    id: model.id({ prefix: "pqs" }).primaryKey(),
    link_id: model.text(),
    supplier_id: model.text(),
    product_id: model.text().nullable(),
    /** 0..100, null when no rule had data. */
    score: model.number().nullable(),
    rules_version: model.text(),
    components: model.json(),
    computed_at: model.dateTime(),
  })
  .indexes([
    { on: ["link_id"], unique: true },
    { on: ["supplier_id", "score"] },
  ])

export default ProductQualityScore
