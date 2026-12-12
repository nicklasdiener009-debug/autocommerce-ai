import { model } from "@medusajs/framework/utils"

/**
 * An old public product handle and the product it now points to (B127-07).
 * Written by the handle migration that replaces the old default handles
 * (`imp-<source>-<supplier id>`, IR-W2-118 M1); read by the storefront to
 * answer an old URL with a permanent redirect instead of a 404. Holds
 * catalogue data only. The row is the down path of the migration too.
 */
const ProductHandleRedirect = model
  .define("product_handle_redirect", {
    id: model.id({ prefix: "phr" }).primaryKey(),
    old_handle: model.text(),
    new_handle: model.text(),
    product_id: model.text(),
    // IR-W2-122 M1: dark by default; a store opts in per sales channel.
    serve: model.boolean().default(false),
  })
  .indexes([{ on: ["old_handle"], unique: true }, { on: ["product_id"] }])

export default ProductHandleRedirect
