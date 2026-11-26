// Server-side data access for pages and actions. All calls go to the standard
// Medusa Store API or the two custom checkout routes (contract sections 3-7).
import { localeTag, marketCountry, type Locale } from "@/i18n/config"
import { BackendUnavailableError, storeFetch } from "./medusa/client"
import type {
  CheckoutStartResponse,
  CheckoutStatusResponse,
  StoreCart,
  StoreProduct,
  StoreRegion,
  StoreShippingOption,
} from "./medusa/types"

const PRODUCT_FIELDS =
  "*variants.calculated_price,+variants.inventory_quantity,+variants.manage_inventory,+variants.allow_backorder"

const CART_FIELDS =
  "id,region_id,currency_code,email,completed_at,item_subtotal,subtotal,shipping_total,tax_total,total,*items,*shipping_address,*shipping_methods"

export async function getRegion(locale: Locale): Promise<StoreRegion | null> {
  const res = await storeFetch<{ regions: StoreRegion[] }>(
    "/store/regions?fields=id,name,currency_code,*countries&limit=50"
  )
  const country = marketCountry[locale]
  return (
    res.data?.regions.find((region) =>
      (region.countries ?? []).some((c) => c.iso_2?.toLowerCase() === country)
    ) ?? null
  )
}

export async function listProducts(locale: Locale): Promise<StoreProduct[]> {
  const region = await getRegion(locale)
  if (!region) return []
  const query = new URLSearchParams({
    region_id: region.id,
    fields: PRODUCT_FIELDS,
    limit: "50",
    order: "created_at",
  })
  const res = await storeFetch<{ products: StoreProduct[] }>(
    `/store/products?${query}`,
    { locale }
  )
  return res.data?.products ?? []
}

export async function getProductByHandle(
  locale: Locale,
  handle: string
): Promise<StoreProduct | null> {
  if (!/^[a-z0-9-]{1,120}$/.test(handle)) return null
  const region = await getRegion(locale)
  if (!region) return null
  const query = new URLSearchParams({
    handle,
    region_id: region.id,
    fields: PRODUCT_FIELDS,
    limit: "1",
  })
  const res = await storeFetch<{ products: StoreProduct[] }>(
    `/store/products?${query}`,
    { locale }
  )
  return res.data?.products[0] ?? null
}

/**
 * `missing` covers unknown, invalid and completed carts: the backend answers
 * 404 for a completed cart (contract section 4), so the storefront starts a
 * new cart in every one of those cases.
 */
export type CartLookup =
  { status: "none" } | { status: "ok"; cart: StoreCart } | { status: "missing" }

export async function retrieveCart(
  cartId: string | undefined,
  locale?: Locale
): Promise<CartLookup> {
  if (!cartId) return { status: "none" }
  const res = await storeFetch<{ cart: StoreCart }>(
    `/store/carts/${encodeURIComponent(cartId)}?fields=${CART_FIELDS}`,
    { locale }
  )
  if (!res.ok || !res.data || res.data.cart.completed_at)
    return { status: "missing" }
  return { status: "ok", cart: res.data.cart }
}

export async function createCart(locale: Locale): Promise<StoreCart | null> {
  const region = await getRegion(locale)
  if (!region) return null
  // The publishable key is bound to the one demo sales channel, which Medusa
  // assigns to the cart when sales_channel_id is omitted.
  const res = await storeFetch<{ cart: StoreCart }>("/store/carts", {
    method: "POST",
    body: { region_id: region.id, locale: localeTag[locale] },
    locale,
  })
  return res.data?.cart ?? null
}

export async function setCartRegion(cartId: string, locale: Locale) {
  const region = await getRegion(locale)
  if (!region) return false
  const res = await storeFetch<{ cart: StoreCart }>(
    `/store/carts/${encodeURIComponent(cartId)}`,
    {
      method: "POST",
      body: { region_id: region.id, locale: localeTag[locale] },
      locale,
    }
  )
  return res.ok
}

export async function addLineItem(
  cartId: string,
  variantId: string,
  quantity: number
) {
  return storeFetch<{ cart: StoreCart }>(
    `/store/carts/${encodeURIComponent(cartId)}/line-items`,
    { method: "POST", body: { variant_id: variantId, quantity } }
  )
}

export async function updateLineItem(
  cartId: string,
  lineId: string,
  quantity: number
) {
  return storeFetch<{ cart: StoreCart }>(
    `/store/carts/${encodeURIComponent(cartId)}/line-items/${encodeURIComponent(lineId)}`,
    { method: "POST", body: { quantity } }
  )
}

export async function deleteLineItem(cartId: string, lineId: string) {
  return storeFetch<unknown>(
    `/store/carts/${encodeURIComponent(cartId)}/line-items/${encodeURIComponent(lineId)}`,
    { method: "DELETE" }
  )
}

export async function updateCartDetails(
  cartId: string,
  details: {
    email: string
    shipping_address: Record<string, string>
    billing_address: Record<string, string>
  }
) {
  return storeFetch<{ cart: StoreCart }>(
    `/store/carts/${encodeURIComponent(cartId)}`,
    {
      method: "POST",
      body: details,
    }
  )
}

export async function listShippingOptions(cartId: string) {
  const res = await storeFetch<{ shipping_options: StoreShippingOption[] }>(
    `/store/shipping-options?cart_id=${encodeURIComponent(cartId)}`
  )
  return res.data?.shipping_options ?? []
}

export async function addShippingMethod(cartId: string, optionId: string) {
  return storeFetch<{ cart: StoreCart }>(
    `/store/carts/${encodeURIComponent(cartId)}/shipping-methods`,
    { method: "POST", body: { option_id: optionId } }
  )
}

export async function startCheckout(cartId: string) {
  return storeFetch<CheckoutStartResponse>(
    `/store/ac/checkout/${encodeURIComponent(cartId)}/start`,
    { method: "POST", body: {} }
  )
}

export async function getOrderStatus(
  orderRef: string,
  token: string
): Promise<CheckoutStatusResponse | null> {
  const res = await storeFetch<CheckoutStatusResponse>(
    `/store/ac/orders/${encodeURIComponent(orderRef)}/status`,
    { headers: { "x-ac-order-token": token } }
  )
  return statusResult(res.status, res.data)
}

/**
 * Only a 404 means "no access" (unknown ref, missing or wrong token). A 429 or
 * any other failure is temporary and must never hide a customer's order, so
 * it raises BackendUnavailableError ("try again"). 5xx already raised.
 */
export function statusResult(
  httpStatus: number,
  data: CheckoutStatusResponse | null
): CheckoutStatusResponse | null {
  if (httpStatus === 404) return null
  if (httpStatus >= 200 && httpStatus < 300 && data) return data
  throw new BackendUnavailableError(httpStatus)
}

/** Product and variant titles in the current locale for the cart's lines. */
export async function getLocalisedTitles(cart: StoreCart, locale: Locale) {
  const titles = {
    products: {} as Record<string, string>,
    variants: {} as Record<string, string>,
  }
  const ids = [
    ...new Set((cart.items ?? []).map((i) => i.product_id).filter(Boolean)),
  ]
  if (ids.length === 0) return titles
  const query = new URLSearchParams({
    fields: "id,title,variants.id,variants.title",
    limit: "50",
  })
  for (const id of ids) query.append("id[]", id as string)
  const res = await storeFetch<{ products: StoreProduct[] }>(
    `/store/products?${query}`,
    {
      locale,
    }
  )
  for (const product of res.data?.products ?? []) {
    if (product.title) titles.products[product.id] = product.title
    for (const variant of product.variants ?? []) {
      if (variant.title) titles.variants[variant.id] = variant.title
    }
  }
  return titles
}
