// AG-013-18: axe (WCAG 2.1 A/AA) over every storefront page state that does
// not need real Stripe: chooser, catalogue, product, empty and filled cart,
// checkout form (clean and with validation errors), cancelled, return and
// order pages for an unknown reference, newsletter confirm (invalid link)
// and the 404, in nl and de. Fails on serious and critical violations.
// The storefront has no legal pages yet; add them to PAGES when they exist.
// The paid order confirmation needs Stripe and is scanned by the @stripe
// journey only when E2E_STRIPE=1 (see checkout.stripe.spec.ts).
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import { T, tid } from "./support/testids"
import { addProductFromCatalogue, openCart } from "./support/shop"
import type { Locale } from "./support/env"

async function scan(page: Page, name: string) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"])
    .analyze()
  const bad = result.violations
    .filter(
      (v) =>
        v.impact === "serious" ||
        v.impact === "critical" ||
        // Landmarks are moderate in axe but cheap to keep clean.
        v.id === "region" ||
        v.id.startsWith("landmark")
    )
    .map(
      (v) =>
        `${v.id} (${v.impact}): ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(" "))
          .join(" | ")}`
    )
  expect(bad, `axe serious/critical violations on ${name}`).toEqual([])
}

async function visit(page: Page, path: string, name: string) {
  await page.goto(path)
  // Streamed pages show a loading fallback first; scan the settled page.
  await expect(page.locator("main h1").first()).toBeVisible()
  await scan(page, name)
}

for (const locale of ["nl", "de"] as Locale[]) {
  test(`axe: ${locale} storefront pages`, async ({ page }) => {
    // Pages that need no cart.
    await visit(page, "/", "chooser")
    await visit(page, `/${locale}/cart`, `${locale} empty cart`)
    await visit(page, `/${locale}/checkout/cancelled`, `${locale} cancelled`)
    await visit(page, `/${locale}/checkout/return`, `${locale} return, no ref`)
    await visit(
      page,
      `/${locale}/checkout/return?ref=unknown`,
      `${locale} return, unknown ref`
    )
    await visit(page, `/${locale}/order/unknown`, `${locale} order, unknown`)
    await visit(
      page,
      `/${locale}/newsletter/confirm`,
      `${locale} newsletter invalid`
    )
    await visit(page, `/${locale}/no-such-page`, `${locale} 404`)

    // Catalogue, product, filled cart and checkout.
    const product = await addProductFromCatalogue(page, locale)
    await scan(page, `${locale} product ${product.handle}`)
    await page.goto(`/${locale}`)
    await scan(page, `${locale} catalogue`)
    await openCart(page)
    await scan(page, `${locale} cart`)
    await tid(page, T.checkoutButton).click()
    await expect(page.locator('main').locator('[name="email"]')).toBeVisible()
    await scan(page, `${locale} checkout form`)

    // Error state: aria on the validation message.
    await page.locator('main').locator('[name="email"]').fill("not-an-email")
    await tid(page, T.checkoutSubmit).click()
    await expect(tid(page, T.checkoutError).first()).toBeVisible()
    await scan(page, `${locale} checkout with errors`)
  })
}
