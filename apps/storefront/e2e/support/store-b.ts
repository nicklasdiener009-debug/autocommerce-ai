// Idempotent store B setup shared by journeys.spec.ts: the same steps as the
// beforeAll of stores.spec.ts (store B exists, the demo product is linked to
// its channel at base price + 5 EUR; a second-store product, never the
// checkout product). Returns null when the run has no store B.
import {
  addProductToChannel,
  adminLogin,
  ensureCostData,
  ensureStoreB,
  productChannels,
  setStorePrice,
} from "./admin"
import { purchasableProduct, regionId, storeGet } from "./backend"

export const STORE_B_URL = process.env.E2E_STOREFRONT_B_URL ?? ""
export const HAS_STORE_B = Boolean(
  STORE_B_URL && process.env.E2E_ADMIN_EMAIL && process.env.E2E_ADMIN_PASSWORD
)

export async function prepareStoreB() {
  const admin = await adminLogin(
    process.env.E2E_ADMIN_EMAIL ?? "",
    process.env.E2E_ADMIN_PASSWORD ?? ""
  )
  const { store, key } = await ensureStoreB(admin, STORE_B_URL)
  const product = await purchasableProduct("nl", "second-store")
  const linked = await productChannels(admin, product.handle)
  if (!linked.channels.includes(store.sales_channel_id)) {
    const region = await regionId("nl")
    const fromA = await storeGet<{
      products: {
        variants: { calculated_price: { calculated_amount: number } }[]
      }[]
    }>(
      `/store/products?handle=${product.handle}&region_id=${region}&country_code=nl&fields=${encodeURIComponent("id,*variants.calculated_price")}`
    )
    const base = Math.round(
      fromA.body.products[0].variants[0].calculated_price.calculated_amount *
        100
    )
    await setStorePrice(admin, store.id, product.variantId, base + 500)
    await ensureCostData(admin, store.id, product.variantId, base + 500)
    addProductToChannel(store.sales_channel_id, linked.id)
  }
  return { key, product }
}
