import { model } from "@medusajs/framework/utils"

/**
 * A possible "same product from several suppliers" (supplier-pipeline.md
 * section 7.1 rule 5). Never merged automatically: an operator decision is
 * only recorded. `link_a_id` < `link_b_id` so a pair is stored once.
 */
const SupplierMatchCandidate = model
  .define("supplier_match_candidate", {
    id: model.id({ prefix: "smatch" }).primaryKey(),
    kind: model.enum(["same_gtin", "same_brand_mpn"]),
    link_a_id: model.text(),
    link_b_id: model.text(),
    supplier_a_id: model.text(),
    supplier_b_id: model.text(),
    /** The shared GTIN-14 or folded brand|mpn. */
    match_key: model.text(),
    status: model
      .enum(["proposed", "confirmed_same", "different", "ignored"])
      .default("proposed"),
    decided_at: model.dateTime().nullable(),
    /** Admin actor ID that recorded the decision. */
    decided_by: model.text().nullable(),
    note: model.text().nullable(),
  })
  .indexes([
    { on: ["kind", "link_a_id", "link_b_id", "match_key"], unique: true },
    { on: ["status"] },
  ])

export default SupplierMatchCandidate
