// Direct calls to the Medusa Store API and the two custom routes
// (first-shopping-journey.md sections 3, 4 and 7). Tests use these to assert
// backend truth (payment state, order items, totals), never only the UI.
import { expect, type BrowserContext } from "@playwright/test"
import { BACKEND_URL, PUBLISHABLE_KEY, type Locale, MARKETS } from "./env"

const MEDUSA_LOCALE: Record<Locale, string> = { nl: "nl-NL", de: "de-DE" }

export type OrderState = "pending" | "paid" | "failed" | "expired" | "canceled"

export interface StatusOrder {
  display_id: number
  items: {
    title: string
    variant_title?: string | null
    quantity: number
    unit_price: number
    total: number
  }[]
  subtotal: number
  shipping_total: number
  tax_total: number
  total: number
  currency_code: string
  email: string
}

function headers(extra: Record<string, string> = {}, key = PUBLISHABLE_KEY) {
  return { "x-publishable-api-key": key, ...extra }
}

export async function storeGet<T = unknown>(
  path: string,
  locale?: Locale,
  key?: string
): Promise<{ status: number; body: T; ms: number }> {
  const start = performance.now()
  const res = await fetch(`${BACKEND_URL}${path}`, {
    headers: headers(
      locale ? { "x-medusa-locale": MEDUSA_LOCALE[locale] } : {},
      key
    ),
  })
  const body = (await res.json().catch(() => ({}))) as T
  return { status: res.status, body, ms: performance.now() - start }
}

export async function storePost<T = unknown>(
  path: string,
  data: unknown
): Promise<{ status: number; body: T; ms: number }> {
  const start = performance.now()
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method: "POST",
    headers: headers({ "content-type": "application/json" }),
    body: JSON.stringify(data),
  })
  const body = (await res.json().catch(() => ({}))) as T
  return { status: res.status, body, ms: performance.now() - start }
}

export async function regionId(locale: Locale): Promise<string> {
  const { status, body } = await storeGet<{
    regions: { id: string; name: string }[]
  }>("/store/regions")
  expect(status, "GET /store/regions").toBe(200)
  const region = body.regions.find((r) => r.name === MARKETS[locale].region)
  expect(region, `region ${MARKETS[locale].region} is seeded`).toBeTruthy()
  return region!.id
}

/**
 * Products also sold by the second demo store (seed-demo STORE2_HANDLES) cost
 * 10 % more there, and the price floor refuses a general-channel cart that
 * undercuts any store (reason undercuts_store). Checkout journeys therefore
 * use a product only the first store sells.
 */
const SECOND_STORE_HANDLES = [
  "demo-mug",
  "demo-t-shirt",
  "demo-tote-bag",
  "demo-notebook",
  "demo-water-bottle",
]

export interface DemoProduct {
  handle: string
  title: string
  variantId: string
}

/**
 * A seeded product that is purchasable in the region and has exactly one
 * variant in stock, so the product page needs no option choice.
 *
 * pool "first-store" (checkout journeys, perf) never returns a product another
 * store sells. pool "second-store" is for the E2E store B (stores.spec,
 * journeys via prepareStoreB): it gets a store price above base there, so it
 * must never be the checkout product, or the demo channel undercuts store B
 * and checkout start answers 409 below_store_price (B155-02).
 */
export async function purchasableProduct(
  locale: Locale,
  pool: "first-store" | "second-store" = "first-store"
): Promise<DemoProduct> {
  const rid = await regionId(locale)
  const fields =
    "id,handle,title,*variants,+variants.inventory_quantity,*variants.calculated_price"
  const { status, body } = await storeGet<{
    products: {
      handle: string
      title: string
      variants: {
        id: string
        inventory_quantity?: number
        manage_inventory?: boolean
        calculated_price?: unknown
      }[]
    }[]
  }>(
    `/store/products?region_id=${rid}&limit=50&fields=${encodeURIComponent(fields)}`,
    locale
  )
  expect(status, "GET /store/products").toBe(200)
  const product = body.products.find(
    (p) =>
      p.handle.startsWith("demo-") &&
      SECOND_STORE_HANDLES.includes(p.handle) === (pool === "second-store") &&
      p.variants.length === 1 &&
      p.variants[0].calculated_price &&
      (p.variants[0].inventory_quantity ?? 0) > 0
  )
  expect(
    product,
    `a single-variant, in-stock demo product exists (${pool})`
  ).toBeTruthy()
  return {
    handle: product!.handle,
    title: product!.title,
    variantId: product!.variants[0].id,
  }
}

export interface StoreCart {
  id: string
  region_id: string
  completed_at: string | null
  currency_code: string
  total: number
  items: { id: string; variant_id: string; quantity: number }[]
}

/** A cart is only readable with its own store's key (store isolation). */
export async function getCart(
  cartId: string,
  key?: string
): Promise<StoreCart> {
  const { status, body } = await storeGet<{ cart: StoreCart }>(
    `/store/carts/${cartId}`,
    undefined,
    key
  )
  expect(status, `GET /store/carts/${cartId}`).toBe(200)
  return body.cart
}

/** Contract v2 section 4: a completed cart answers 404 on the store API. */
export async function expectCartGone(cartId: string) {
  const { status } = await storeGet(`/store/carts/${cartId}`)
  expect(status, "GET /store/carts/:id of a completed cart").toBe(404)
}

/** Guest order access: GET /store/ac/orders/:order_ref/status (contract v2 section 7). */
export async function orderStatus(
  ref: string,
  token: string
): Promise<{ http: number; state?: OrderState; order?: StatusOrder }> {
  const res = await fetch(
    `${BACKEND_URL}/store/ac/orders/${encodeURIComponent(ref)}/status`,
    {
      headers: headers({ "x-ac-order-token": token }),
    }
  )
  const body = (await res.json().catch(() => ({}))) as {
    state?: OrderState
    order?: StatusOrder
  }
  return { http: res.status, ...body }
}

/** Waits until the backend reports `paid` (webhook processed) or times out. */
export async function waitForPaid(
  ref: string,
  token: string,
  timeoutMs = 60_000
) {
  let last: Awaited<ReturnType<typeof orderStatus>> | undefined
  await expect
    .poll(
      async () => {
        last = await orderStatus(ref, token)
        return last.state
      },
      { timeout: timeoutMs, intervals: [1000] }
    )
    .toBe("paid")
  return last!
}

/** Asserts the backend never reports `paid` during the window. */
export async function expectNeverPaid(
  ref: string,
  token: string,
  windowMs = 15_000
) {
  const end = Date.now() + windowMs
  let state: OrderState | undefined
  while (Date.now() < end) {
    const s = await orderStatus(ref, token)
    expect(s.http, "status route answers for the owner of the token").toBe(200)
    state = s.state
    expect(state, "backend payment state").not.toBe("paid")
    expect(s.order, "no order data before payment").toBeUndefined()
    await new Promise((r) => setTimeout(r, 1000))
  }
  return state
}

/** Cart ID from the httpOnly `ac_cart` cookie (contract section 4). */
export async function cartCookies(context: BrowserContext) {
  const cart = (await context.cookies()).find((c) => c.name === "ac_cart")
  expect(cart?.value, "ac_cart cookie is set").toBeTruthy()
  expect(cart!.httpOnly, "ac_cart is httpOnly").toBe(true)
  return { cartId: cart!.value }
}

/** All `ac_order_<order_ref>` cookies as name -> value. */
export async function orderCookies(context: BrowserContext) {
  const out = new Map<string, { value: string; httpOnly: boolean }>()
  for (const c of await context.cookies())
    if (c.name.startsWith("ac_order_"))
      out.set(c.name, { value: c.value, httpOnly: c.httpOnly })
  return out
}
