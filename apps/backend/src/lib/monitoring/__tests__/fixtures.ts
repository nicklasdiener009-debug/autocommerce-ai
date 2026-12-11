import type { LinkInput, ProductStoreInput } from "../types"

/** A product live in store A with nothing to report. */
export const cleanLink = (link_id = "splink_1"): LinkInput => ({
  link_id,
  eligible: true,
  reasons: [],
  stock: "fresh",
  cost: "fresh",
})

export const clean = (
  over: Partial<ProductStoreInput> = {}
): ProductStoreInput => ({
  product_id: "prod_1",
  store_id: "acstore_a",
  published: true,
  linked: true,
  variant_ids: ["variant_1", "variant_2"],
  markets: ["nl"],
  prices: [
    { variant_id: "variant_1", market: "nl" },
    { variant_id: "variant_2", market: "nl" },
  ],
  links: [cleanLink()],
  setup_problems: [],
  ...over,
})
