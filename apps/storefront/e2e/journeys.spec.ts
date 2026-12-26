// Customer journeys in both locales for both stores (AG-013-06), without
// paying: browse, product page, cart edits, checkout form and the guest
// order page. Each journey runs for nl and de on store A (the seeded demo
// store) and, when E2E_STOREFRONT_B_URL is set, on store B.
//
// Journeys the repository cannot run yet are listed as test.fixme with the
// missing piece, so the gap is visible in every report:
//  - paying with the system payment provider (checkout/start only creates
//    Stripe Checkout sessions, STRIPE_CHECKOUT_PROVIDER_ID),
//  (newsletter, cancel, return and privacy requests run against the
//  AG-016-01 store routes; see the self-service block at the end).
// The Stripe paid journey stays in checkout.stripe.spec.ts.
import { expect, test, type Browser } from "@playwright/test"
import { cartCookies, getCart, regionId } from "./support/backend"
import { MARKETS, STOREFRONT_URL, type Locale } from "./support/env"
import { addProductFromCatalogue, openCart, productPath } from "./support/shop"
import { HAS_STORE_B, STORE_B_URL, prepareStoreB } from "./support/store-b"
import { T, tid } from "./support/testids"

// Store B sells a second-store product (prepareStoreB), store A the checkout one.
const STORES = [
  { name: "A", url: STOREFRONT_URL, enabled: true, pool: "first-store" },
  { name: "B", url: STORE_B_URL, enabled: HAS_STORE_B, pool: "second-store" },
] as const
const LOCALES: Locale[] = ["nl", "de"]

let storeBKey: string | undefined
const keyFor = (name: string) => (name === "B" ? storeBKey : undefined)

test.beforeAll(async () => {
  if (HAS_STORE_B) storeBKey = (await prepareStoreB()).key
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
        const product = await addProductFromCatalogue(page, locale, store.pool)
        await expect(page.locator("html")).toHaveAttribute(
          "lang",
          new RegExp(`^${locale}`)
        )
        await openCart(page)
        await expect(tid(page, T.cartLine)).toHaveCount(1)
        const { cartId } = await cartCookies(context)
        expect((await getCart(cartId, keyFor(store.name))).region_id).toBe(
          await regionId(locale)
        )

        const q = tid(page, T.cartLineQuantity).first()
        await q.selectOption("3")
        await expect(tid(page, T.cartCount)).toHaveText("3")
        expect(
          (await getCart(cartId, keyFor(store.name))).items[0].quantity
        ).toBe(3)

        // The cart survives a reload (httpOnly ac_cart cookie).
        await page.reload()
        await expect(tid(page, T.cartCount)).toHaveText("3")

        await tid(page, T.cartLineRemove).first().click()
        await expect(tid(page, T.cartEmpty)).toBeVisible()
        expect((await getCart(cartId, keyFor(store.name))).items).toHaveLength(
          0
        )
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
        await addProductFromCatalogue(page, locale, store.pool)
        await openCart(page)
        await tid(page, T.checkoutButton).click()
        await expect(page).toHaveURL(new RegExp(`/${locale}/checkout$`))
        await expect(tid(page, T.cartTotal)).toContainText("€")
        const m = MARKETS[locale]
        await page
          .locator("main")
          .locator('[name="email"]')
          .fill("not-an-email")
        await page.locator('[name="first_name"]').fill("Test")
        await page.locator('[name="last_name"]').fill("Klant")
        await page.locator('[name="address_1"]').fill("Teststraat 1")
        await page.locator('[name="postal_code"]').fill(m.postal)
        await page.locator('[name="city"]').fill(m.city)
        await tid(page, T.checkoutSubmit).click()
        await expect(tid(page, T.checkoutError).first()).toBeVisible()
        await expect(page).not.toHaveURL(/checkout\.stripe\.com/)
        const { cartId } = await cartCookies(context)
        const cart = await getCart(cartId, keyFor(store.name))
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

// Still missing: each needs a backend route first. One fixme per journey
// keeps the gap listed.
for (const [name, missing] of [
  [
    "checkout with the system payment provider and order confirmation",
    "checkout/start creates Stripe sessions only; no pp_system path",
  ],
] as const)
  for (const locale of LOCALES)
    test.fixme(`${name} (${locale}): ${missing}`, () => {})

// Self-service pages (AG-016-02) against the store routes of contract
// section 15. A real paid order is not needed: an unknown order must answer
// the one identical "not found" text, which proves the whole form -> action
// -> backend path. Sign-up needs the consent hash key on the backend.
const SERVICE = [
  ["cancel", "cancel request for an order"],
  ["return", "return request for an order"],
] as const
for (const [kind, name] of SERVICE)
  for (const locale of LOCALES)
    test(`${name} (${locale}): unknown order answers the identical not-found text`, async ({
      browser,
    }) => {
      const { context, page } = await shopper(browser, STOREFRONT_URL, locale)
      try {
        await page.goto(`/${locale}/service/${kind}`)
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
          "content",
          /noindex/
        )
        await page.locator('input[name="display_id"]').fill("987654321")
        await page
          .locator("main")
          .locator('input[name="email"]')
          .fill("nobody@example.com")
        await tid(page, T.serviceSubmit).click()
        const outcome = tid(page, T.serviceOutcome)
        await expect(outcome).toBeVisible()
        await expect(outcome.locator("[data-outcome]")).toHaveAttribute(
          "data-outcome",
          /not_found|rate_limited/
        )
        expect(page.url()).not.toContain("nobody")
      } finally {
        await context.close()
      }
    })

for (const locale of LOCALES) {
  test(`cancel form (${locale}): empty submit shows linked field errors`, async ({
    browser,
  }) => {
    const { context, page } = await shopper(browser, STOREFRONT_URL, locale)
    try {
      await page.goto(`/${locale}/service/cancel`)
      await tid(page, T.serviceSubmit).click()
      await expect(tid(page, T.serviceErrors)).toBeVisible()
      await expect(tid(page, T.serviceErrors)).toBeFocused()
      await expect(page.locator("#svc-email")).toHaveAttribute(
        "aria-invalid",
        "true"
      )
    } finally {
      await context.close()
    }
  })

  test(`privacy request (${locale}): export / erasure is received`, async ({
    browser,
  }) => {
    const { context, page } = await shopper(browser, STOREFRONT_URL, locale)
    try {
      await page.goto(`/${locale}/service/privacy`)
      await page
        .locator("main")
        .locator('input[name="email"]')
        .fill("privacy-e2e@example.com")
      await page.locator('input[name="kind"][value="access"]').check()
      await tid(page, T.serviceSubmit).click()
      await expect(
        tid(page, T.serviceOutcome).locator("[data-outcome]")
      ).toHaveAttribute("data-outcome", /received|rate_limited/)
    } finally {
      await context.close()
    }
  })

  test(`newsletter sign-up (${locale}): footer form asks for confirmation`, async ({
    browser,
  }) => {
    const { context, page } = await shopper(browser, STOREFRONT_URL, locale)
    try {
      await chooseFooter(page, locale)
      await page
        .locator("#newsletter-email")
        .fill(`news-${Date.now()}@example.com`)
      await tid(page, T.newsletterSubmit).click()
      const out = tid(page, T.newsletterOutcome).locator("[data-outcome]")
      await expect(out).toBeVisible()
      test.skip(
        (await out.getAttribute("data-outcome")) === "unavailable",
        "backend has no consent hash key"
      )
      await expect(out).toHaveAttribute("data-outcome", /received|rate_limited/)
    } finally {
      await context.close()
    }
  })

  test(`footer links the self-service pages (${locale})`, async ({
    browser,
  }) => {
    const { context, page } = await shopper(browser, STOREFRONT_URL, locale)
    try {
      await chooseFooter(page, locale)
      const links = tid(page, T.footerService).getByRole("link")
      // cancel, return, withdraw (B162-04a), privacy
      await expect(links).toHaveCount(4)
      await expect(page.getByTestId("footer-withdraw")).toHaveAttribute(
        "href",
        `/${locale}/service/withdraw`
      )
      await links.first().click()
      await expect(page).toHaveURL(new RegExp(`/${locale}/service/cancel$`))
    } finally {
      await context.close()
    }
  })
}

async function chooseFooter(
  page: import("@playwright/test").Page,
  locale: Locale
) {
  await page.goto(`/${locale}`)
  await expect(tid(page, T.demoBanner)).toBeVisible()
}
