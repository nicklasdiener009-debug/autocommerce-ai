// Customer actions in the storefront, written against the contract and the
// test ids in testids.ts.
import { expect, type Page } from "@playwright/test"
import { FIELDS, T, tid } from "./testids"
import { MARKETS, type Locale } from "./env"
import {
  cartCookies,
  orderCookies,
  purchasableProduct,
  type DemoProduct,
} from "./backend"

export const productPath = (locale: Locale, handle: string) =>
  `/${locale}/products/${handle}`

/** Market chooser at / (no IP redirect), then the catalogue for the locale. */
export async function chooseMarket(page: Page, locale: Locale) {
  await page.goto("/")
  await expect(page).toHaveURL(/\/$/)
  await tid(page, T.marketLink(locale)).click()
  await expect(page).toHaveURL(new RegExp(`/${locale}(/|$)`))
  await expect(tid(page, T.demoBanner)).toBeVisible()
}

/** Browses to a purchasable product from the catalogue and adds it. */
export async function addProductFromCatalogue(
  page: Page,
  locale: Locale,
  pool: "first-store" | "second-store" = "first-store"
): Promise<DemoProduct> {
  const product = await purchasableProduct(locale, pool)
  await chooseMarket(page, locale)
  const card = tid(page, T.productCard).filter({ hasText: product.title })
  await expect(card.first(), `catalogue lists ${product.handle}`).toBeVisible()
  await card.first().click()
  await expect(page).toHaveURL(
    new RegExp(`${productPath(locale, product.handle)}$`)
  )
  await expect(tid(page, T.productTitle)).toHaveText(product.title)
  await expect(tid(page, T.productPrice)).toContainText("€")
  await tid(page, T.addToCart).click()
  await expect(tid(page, T.cartCount)).toHaveText("1")
  return product
}

export async function openCart(page: Page) {
  await tid(page, T.cartLink).click()
  await expect(tid(page, T.cartLine).first()).toBeVisible()
}

export async function setFirstLineQuantity(page: Page, quantity: number) {
  const q = tid(page, T.cartLineQuantity).first()
  const tag = await q.evaluate((el) => el.tagName.toLowerCase())
  if (tag === "select") await q.selectOption(String(quantity))
  else {
    await q.fill(String(quantity))
    await q.press("Enter")
  }
  await expect(tid(page, T.cartCount)).toHaveText(String(quantity))
}

/**
 * Fills the guest checkout form (contract section 5) and submits it. Returns
 * the cart ID (from `ac_cart`), the opaque order_ref and the access token
 * (from the new or rewritten `ac_order_<order_ref>` cookie) and the Stripe URL.
 */
export async function startCheckout(
  page: Page,
  locale: Locale,
  stripePage: RegExp = /^https:\/\/checkout\.stripe\.com\//,
  opts: { retryChangedTotal?: boolean; timeoutMs?: number } = {}
) {
  await tid(page, T.checkoutButton).click()
  const m = MARKETS[locale]
  const values: Record<(typeof FIELDS)[number], string> = {
    email: `e2e+${locale}-${Date.now()}@example.com`,
    first_name: "Test",
    last_name: locale === "nl" ? "Klant" : "Kunde",
    address_1: locale === "nl" ? "Teststraat 1" : "Teststraße 1",
    postal_code: m.postal,
    city: m.city,
  }
  for (const name of FIELDS)
    await page.locator(`[name="${name}"]`).fill(values[name])
  const shipping = tid(page, T.shippingOption)
  if ((await shipping.count()) > 0) await shipping.first().check()
  const { cartId } = await cartCookies(page.context())
  const before = await orderCookies(page.context())
  await tid(page, T.checkoutSubmit).click()
  // Choosing the address adds the shipping rate (D-045), so the first submit
  // can answer "the total changed, check it and continue": the form then shows
  // the new total and the second submit goes through.
  const timeout = opts.timeoutMs ?? 30_000
  if (opts.retryChangedTotal === false) {
    await page.waitForURL(stripePage, { timeout })
  } else {
    const reached = await page
      .waitForURL(stripePage, { timeout: 10_000 })
      .then(() => true)
      .catch(() => false)
    if (!reached) {
      await expect(tid(page, T.checkoutError)).toBeVisible()
      await tid(page, T.checkoutSubmit).click()
      await page.waitForURL(stripePage, { timeout })
    }
  }
  const after = await orderCookies(page.context())
  const fresh = [...after].filter(
    ([name, c]) => before.get(name)?.value !== c.value
  )
  expect(
    fresh,
    "exactly one ac_order_<order_ref> cookie set by the checkout start"
  ).toHaveLength(1)
  const [name, cookie] = fresh[0]
  expect(cookie.httpOnly, "order-access cookie is httpOnly").toBe(true)
  return {
    cartId,
    ref: name.slice("ac_order_".length),
    token: cookie.value,
    email: values.email,
    stripeUrl: page.url(),
  }
}
