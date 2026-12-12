import { buildInputs } from "../../validation/run/inputs"
import type { StoreContext } from "../../validation/run/ports"
import type { ValidationInputs } from "../../validation/types"
import type {
  ProductStatus,
  PublicationEvent,
  StorePrice,
  StoreProfile,
  StoreState,
} from "../types"
import { notFound } from "./errors"
import type { LaunchDeps } from "./ports"

/**
 * Reads of the current Medusa state of a product in one store
 * (product-lifecycle.md section 7.2). Store prices are the store's own
 * prices exactly as validation sees them: the store's `override` list,
 * priced with the store's channel and its market's region.
 */

export type ProductState = { product_status: ProductStatus; store: StoreState }

export const storeContext = (s: StoreProfile): StoreContext => ({
  id: s.id,
  sales_channel_id: s.sales_channel_id,
  price_list_id: s.price_list_id,
  market: s.market,
})

/** `published` stays `published`; any other Medusa status counts as `draft`. */
export const asProductStatus = (s: string | null | undefined): ProductStatus =>
  s === "published" ? "published" : "draft"

/** The store's own prices from validation inputs, one row per variant and market. */
export function ownPrices(
  inputs: Pick<ValidationInputs, "prices">,
  store: Pick<StoreProfile, "market">
): StorePrice[] {
  return inputs.prices
    .filter((p) => p.market === store.market && p.includes_vat !== null)
    .map((p) => ({
      variant_id: p.variant_id,
      market: p.market,
      amount: p.price.amount_minor,
      currency: "eur" as const,
      tax_inclusive: p.includes_vat as boolean,
    }))
}

/** Loads the validation view of a link for a store: the inputs a run would use. */
export async function loadInputs(
  deps: LaunchDeps,
  link_id: string,
  store: StoreProfile
) {
  const raw = await deps.validation.source.load(link_id, storeContext(store))
  if (!raw) throw notFound("link")
  if (!raw.link.product_id) throw notFound("product")
  return { raw, inputs: buildInputs(raw, []) }
}

export async function readState(
  deps: LaunchDeps,
  link_id: string,
  product_id: string,
  store: StoreProfile
): Promise<ProductState> {
  const product = await deps.catalogue.product(product_id)
  if (!product) throw notFound("product")
  const { inputs } = await loadInputs(deps, link_id, store)
  return {
    product_status: asProductStatus(product.status),
    store: {
      linked: product.channel_ids.includes(store.sales_channel_id),
      prices: ownPrices(inputs, store),
    },
  }
}

/** Whether the latest applied event of a store leaves the product linked there. */
const isLive = (e: PublicationEvent) => e.after?.store?.linked === true

/** Stores where the product's latest applied publication left it linked. */
export async function liveStoreIds(
  deps: LaunchDeps,
  product_id: string
): Promise<string[]> {
  return (await deps.stores.latestAppliedEvents(product_id))
    .filter(isLive)
    .map((e) => e.store_id)
    .sort()
}

const priceKey = (p: Pick<StorePrice, "variant_id" | "market">) =>
  `${p.variant_id}\u0000${p.market}`

/**
 * Whether the state read back is what was intended: the link, every intended
 * price (amount and currency) and the product status.
 */
export function matchesIntended(
  after: ProductState,
  intended: StoreState,
  status: ProductStatus
): boolean {
  if (after.product_status !== status) return false
  if (after.store.linked !== intended.linked) return false
  const read = new Map(after.store.prices.map((p) => [priceKey(p), p]))
  return intended.prices.every((p) => {
    const r = read.get(priceKey(p))
    return !!r && r.amount === p.amount && r.currency === p.currency
  })
}
