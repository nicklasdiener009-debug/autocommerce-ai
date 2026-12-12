// Customer journeys in both locales for both stores (AG-013-06), without
// paying: browse, product page, cart edits, checkout form and the guest
// order page. Each journey runs for nl and de on store A (the seeded demo
// store) and, when E2E_STOREFRONT_B_URL is set, on store B.
//
// Journeys the repository cannot run yet are listed as test.fixme with the
// missing piece, so the gap is visible in every report:
//  - paying with the system payment provider (checkout/start only creates
//    Stripe Checkout sessions, STRIPE_CHECKOUT_PROVIDER_ID),
//  - newsletter confirmation, cancel request, return request, privacy
//    request (no store route or storefront page exists on main yet).
// The Stripe paid journey stays in checkout.stripe.spec.ts.
import { expect, test, type Browser } from "@playwright/test"
import { cartCookies, getCart, regionId } from "./support/backend"
import { MARKETS, STOREFRONT_URL, type Locale } from "./support/env"
import { addProductFromCatalogue, openCart, productPath } from "./support/shop"
import { HAS_STORE_B, STORE_B_URL, prepareStoreB } from "./support/store-b"
import { T, tid } from "./support/testids"

const STORES = [
  { name: "A", url: STOREFRONT_URL, enabled: true },
  { name: "B", url: STORE_B_URL, enabled: HAS_STORE_B },
]
const LOCALES: Locale[] = ["nl", "de"]

test.beforeAll(async () => {
  if (HAS_STORE_B) await prepareStoreB()
})

async function shopper(browser: Browser, baseURL: string, locale: Locale) {
  const context = await browser.newContext({
    baseURL,
    locale: locale === "nl" ? "nl-NL" : "de-DE",
  })
  return { context, page: await context.newPage() }
}

for (const store of STORES) {
  for (const locale of LOCALES) {
    const label = `store ${store.name} / ${locale}`

    test(`${label}: browse, product, cart edit and remove`, async ({
      browser,
    }) => {
      test.skip(!store.enabled, "no E2E_STOREFRONT_B_URL / admin user")
      const { context, page } = await shopper(browser, store.url, locale)
      try {
        const product = await addProductFromCatalogue(page, locale)
        await expect(page.locator("html")).toHaveAttribute(
          "lang",
          new RegExp(`^${locale}`)
        )
        await openCart(page)
        await expect(tid(page, T.cartLine)).toHaveCount(1)
        const { cartId } = await cartCookies(context)
        expect((await getCart(cartId)).region_id).toBe(await regionId(locale))

        const q = tid(page, T.cartLineQuantity).first()
        await q.selectOption("3")
        await expect(tid(page, T.cartCount)).toHaveText("3")
        expect((await getCart(cartId)).items[0].quantity).toBe(3)

        // The cart survives a reload (httpOnly ac_cart cookie).
        await page.reload()
        await expect(tid(page, T.cartCount)).toHaveText("3")

        await tid(page, T.cartLineRemove).first().click()
        await expect(tid(page, T.cartEmpty)).toBeVisible()
        expect((await getCart(cartId)).items).toHaveLength(0)
        await page.goto(productPath(locale, product.handle))
        await expect(tid(page, T.productTitle)).toHaveText(product.title)
      } finally {
        await context.close()
      }
    })

    test(`${label}: checkout form validates and keeps the cart`, async ({
      browser,
    }) => {
      test.skip(!store.enabled, "no E2E_STOREFRONT_B_URL / admin user")
      const { context, page } = await shopper(browser, store.url, locale)
      try {
        await addProductFromCatalogue(page, locale)
        await openCart(page)
        await tid(page, T.checkoutButton).click()
        await expect(page).toHaveURL(new RegExp(`/${locale}/checkout$`))
        await expect(tid(page, T.cartTotal)).toContainText("€")
        const m = MARKETS[locale]
        await page.locator('[name="email"]').fill("not-an-email")
        await page.locator('[name="first_name"]').fill("Test")
        await page.locator('[name="last_name"]').fill("Klant")
        await page.locator('[name="address_1"]').fill("Teststraat 1")
        await page.locator('[name="postal_code"]').fill(m.postal)
        await page.locator('[name="city"]').fill(m.city)
        await tid(page, T.checkoutSubmit).click()
        await expect(tid(page, T.checkoutError).first()).toBeVisible()
        await expect(page).not.toHaveURL(/checkout\.stripe\.com/)
        const { cartId } = await cartCookies(context)
        const cart = await getCart(cartId)
        expect(cart.completed_at).toBeNull()
        expect(cart.items).toHaveLength(1)
      } finally {
        await context.close()
      }
    })

    test(`${label}: unknown order reference shows no order data`, async ({
      browser,
    }) => {
      test.skip(!store.enabled, "no E2E_STOREFRONT_B_URL / admin user")
      const { context, page } = await shopper(browser, store.url, locale)
      try {
        await page.goto(`/${locale}/order/ord_unknown_e2e`)
        await expect(tid(page, T.orderLine)).toHaveCount(0)
        await expect(tid(page, T.orderDisplayId)).toHaveCount(0)
      } finally {
        await context.close()
      }
    })
  }
}

// Missing on main and claude/prompt-009-015-wave-2c (checked 2026-12-12): each needs a backend route and
// storefront page first. Keep one fixme per journey so the gap stays listed.
for (const [name, missing] of [
  [
    "checkout with the system payment provider and order confirmation",
    "checkout/start creates Stripe sessions only; no pp_system path",
  ],
  ["newsletter sign-up and confirm", "no store route POST /store/ac/marketing/consent (sign-up) and no page /[locale]/newsletter/confirm on main or wave-2c; confirm route and page exist only on task/AG-013-04-confirm-page"],
  ["cancel request for an order", "no store route /store/ac/orders/[order_ref]/cancel-request and no storefront page"],
  ["return request for an order", "no store route /store/ac/orders/[order_ref]/return-request and no storefront page"],
  ["privacy request (export / erasure)", "no store route /store/ac/privacy/requests and no storefront page"],
] as const)
  for (const locale of LOCALES)
    test.fixme(`${name} (${locale}): ${missing}`, () => {})
