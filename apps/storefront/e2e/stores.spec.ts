// Two stores, two prices (AG-007-10, product-lifecycle.md 7.2): the same
// storefront app, built twice with two publishable keys, shows each store's
// price on the product page, in the cart and at checkout, and the checkout
// start on store B reaches Stripe with store B's price plus shipping.
//
// Store A is the seeded demo store (E2E_STOREFRONT_URL, base price). Store B
// is created through POST /admin/ac/stores by e2e/ci/store-b-key.mjs before
// its build (E2E_STOREFRONT_B_URL). Skipped unless both are set.
//
// Setup deviation from the brief, on purpose: the launch package, its two
// approvals and POST /admin/ac/launch/publish need a supplier link in
// lifecycle state 4 to 6 (supplier import, research, validation per store),
// and `restart_required` has no route; the seeded demo products have no link.
// So the spec writes store B's price through the store_launch price route
// (the only allowed price write) and then adds the product to store B's
// channel in-process with a backend E2E fixture, because Medusa's admin route
// refuses store-channel links (AG-007-12). The publication path itself is
// proven by apps/backend/integration-tests/http/store-launch.spec.ts.
import { expect, test, type Browser, type Page } from "@playwright/test"
import {
  addProductToChannel,
  adminLogin,
  ensureCostData,
  ensureStoreB,
  productChannels,
  setStorePrice,
} from "./support/admin"
import {
  purchasableProduct,
  regionId,
  storeGet,
  type DemoProduct,
} from "./support/backend"
import { BACKEND_URL, STOREFRONT_URL, STRIPE_ENABLED } from "./support/env"
import { productPath, startCheckout } from "./support/shop"
import { T, tid } from "./support/testids"

const STORE_B_URL = process.env.E2E_STOREFRONT_B_URL ?? ""
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? ""
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? ""
/** Store B charges this much more than the base price, in cents. */
const STORE_B_EXTRA_MINOR = 500

test.skip(
  !STORE_B_URL || !ADMIN_EMAIL || !ADMIN_PASSWORD,
  "needs E2E_STOREFRONT_B_URL (a second storefront build with store B's key) and the E2E admin user"
)
// Every test reads the store B setup from beforeAll; one worker anyway.
test.describe.configure({ mode: "serial" })

/** How the storefront shows an amount (lib/money.ts, nl locale). */
const euro = (minor: number) =>
  new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(
    minor / 100
  )
/** The shown amount as a whole word, so € 17,00 never matches € 117,00. */
const shows = (minor: number) =>
  new RegExp(
    `(^|[^0-9,.])${euro(minor).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^0-9])`
  )
const minor = (major: number) => Math.round(major * 100)

/** Product price as the Store API calculates it for a publishable key. */
async function apiPrice(
  key: string,
  handle: string,
  region: string
): Promise<number | null> {
  const res = await fetch(
    `${BACKEND_URL}/store/products?handle=${encodeURIComponent(handle)}&region_id=${region}&country_code=nl&fields=${encodeURIComponent("id,*variants.calculated_price")}`,
    { headers: { "x-publishable-api-key": key } }
  )
  expect(res.status, `GET /store/products?handle=${handle}`).toBe(200)
  const body = (await res.json()) as {
    products: {
      variants: { calculated_price?: { calculated_amount: number } }[]
    }[]
  }
  const amount =
    body.products[0]?.variants[0]?.calculated_price?.calculated_amount
  return typeof amount === "number" ? minor(amount) : null
}

type BackendCart = {
  items: { quantity: number; unit_price: number }[]
  item_total: number
  shipping_total: number
  total: number
  sales_channel_id: string
  payment_collection?: { amount: number; currency_code: string } | null
}

async function cartWithKey(key: string, cartId: string): Promise<BackendCart> {
  const fields = "+payment_collection.amount,+payment_collection.currency_code"
  const res = await fetch(
    `${BACKEND_URL}/store/carts/${cartId}?fields=${fields}`,
    {
      headers: { "x-publishable-api-key": key },
    }
  )
  expect(res.status, "GET /store/carts/:id with store B's key").toBe(200)
  return ((await res.json()) as { cart: BackendCart }).cart
}

let product: DemoProduct
let keyB = ""
let channelB = ""
let basePrice = 0
let storePrice = 0

test.beforeAll(async () => {
  const admin = await adminLogin(ADMIN_EMAIL, ADMIN_PASSWORD)
  const { store, key } = await ensureStoreB(admin, STORE_B_URL)
  keyB = key
  channelB = store.sales_channel_id

  // The demo product as store A (the seeded key) sells it.
  product = await purchasableProduct("nl", "second-store")
  const region = await regionId("nl")
  const linked = await productChannels(admin, product.handle)
  const fromA = await storeGet<{
    products: {
      variants: { calculated_price: { calculated_amount: number } }[]
    }[]
  }>(
    `/store/products?handle=${product.handle}&region_id=${region}&country_code=nl&fields=${encodeURIComponent("id,*variants.calculated_price")}`
  )
  expect(fromA.status).toBe(200)
  basePrice = minor(
    fromA.body.products[0].variants[0].calculated_price.calculated_amount
  )

  if (!linked.channels.includes(channelB)) {
    // A price change of a product linked to the store needs a price approval
    // (409 price_approval_required), so the price comes first.
    await setStorePrice(
      admin,
      store.id,
      product.variantId,
      basePrice + STORE_B_EXTRA_MINOR
    )
    // The pricing-alerts job holds a store price without cost data.
    await ensureCostData(
      admin,
      store.id,
      product.variantId,
      basePrice + STORE_B_EXTRA_MINOR
    )
    addProductToChannel(channelB, linked.id)
  }
  // Backend truth before any page: store B's key gets store B's price, the
  // seeded key still the base price.
  storePrice = (await apiPrice(keyB, product.handle, region)) ?? 0
  expect(storePrice, "store B's price on the Store API").toBe(
    basePrice + STORE_B_EXTRA_MINOR
  )
  expect(
    await apiPrice(
      process.env.E2E_PUBLISHABLE_KEY ?? "",
      product.handle,
      region
    )
  ).toBe(basePrice)
})

/**
 * A fresh browser for each store: cookies ignore the port, so two local
 * storefronts in one context would share the ac_cart cookie.
 */
async function shopper(browser: Browser, baseURL: string) {
  const context = await browser.newContext({ baseURL, locale: "nl-NL" })
  return { context, page: await context.newPage() }
}

async function addToCart(page: Page, price: number) {
  await page.goto(productPath("nl", product.handle))
  await expect(tid(page, T.productTitle)).toHaveText(product.title)
  await expect(tid(page, T.productPrice)).toHaveText(shows(price))
  await tid(page, T.addToCart).click()
  await expect(tid(page, T.cartCount)).toHaveText("1")
}

for (const [name, url, price] of [
  ["A (base price)", () => STOREFRONT_URL, () => basePrice],
  ["B (store price)", () => STORE_B_URL, () => storePrice],
] as const) {
  test(`store ${name}: product page, cart and checkout show the store's price`, async ({
    browser,
  }) => {
    const { context, page } = await shopper(browser, url())
    try {
      await addToCart(page, price())
      await tid(page, T.cartLink).click()
      const line = tid(page, T.cartLine)
      await expect(line).toHaveCount(1)
      await expect(line).toHaveText(shows(price()))
      await expect(tid(page, T.cartTotal)).toHaveText(shows(price()))
      await tid(page, T.checkoutButton).click()
      await expect(page).toHaveURL(/\/nl\/checkout$/)
      await expect(tid(page, T.checkoutSubmit)).toBeVisible()
      await expect(tid(page, T.cartTotal)).toHaveText(shows(price()))
    } finally {
      await context.close()
    }
  })
}

test("store B lists only its own product in the catalogue", async ({
  browser,
}) => {
  const { context, page } = await shopper(browser, STORE_B_URL)
  try {
    await page.goto("/nl")
    const cards = tid(page, T.productCard)
    await expect(cards.filter({ hasText: product.title })).toHaveCount(1)
    await expect(cards).toHaveCount(1)
  } finally {
    await context.close()
  }
})

test("@stripe store B: checkout start reaches Stripe with the store price plus shipping", async ({
  browser,
}) => {
  test.skip(!STRIPE_ENABLED, "Stripe test mode not available (E2E_STRIPE != 1)")
  test.setTimeout(120_000)
  const { context, page } = await shopper(browser, STORE_B_URL)
  try {
    await addToCart(page, storePrice)
    await tid(page, T.cartLink).click()
    const { cartId } = await startCheckout(page, "nl")
    await expect(page).toHaveURL(/^https:\/\/checkout\.stripe\.com\//)

    const cart = await cartWithKey(keyB, cartId)
    expect(cart.sales_channel_id, "cart lives in store B").toBe(channelB)
    expect(cart.items).toHaveLength(1)
    expect(minor(cart.items[0].unit_price)).toBe(storePrice)
    // The demo shipping option is free (seed-demo.ts, amount 0); the total
    // must still include whatever shipping the cart carries.
    expect(cart.shipping_total).toBeGreaterThanOrEqual(0)
    const total = storePrice + minor(cart.shipping_total)
    expect(minor(cart.total)).toBe(total)

    // The payment collection Stripe charges holds the same EUR amount.
    // Stripe's hosted page is not read: adaptive pricing may show the
    // runner's local currency (CI showed US$ for a EUR session).
    expect(cart.payment_collection?.currency_code).toBe("eur")
    expect(minor(cart.payment_collection?.amount ?? -1)).toBe(total)
  } finally {
    await context.close()
  }
})
