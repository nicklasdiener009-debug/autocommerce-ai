// Accessibility scan (B134-02): axe on the checkout, order status and return
// pages in nl and de, in the same E2E job as the other specs. Fails on serious
// or critical violations (WCAG 2.0/2.1 A and AA). The order page is scanned
// without a token cookie, so it shows the "not available" state a visitor
// sees; no Stripe call is needed for any page here.
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import { T, tid } from "./support/testids"
import { addProductFromCatalogue, openCart } from "./support/shop"

async function expectNoSeriousA11yIssues(page: Page, name: string) {
  await page.waitForLoadState("networkidle")
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze()
  const serious = result.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical"
  )
  expect(
    serious.map(
      (v) =>
        `${v.id} (${v.impact}): ${v.nodes.length} node(s), e.g. ${v.nodes[0]?.target.join(" ")}`
    ),
    `axe serious/critical violations on ${name}`
  ).toEqual([])
}

for (const locale of ["nl", "de"] as const) {
  test(`axe: checkout form (${locale})`, async ({ page }) => {
    await addProductFromCatalogue(page, locale)
    await openCart(page)
    await tid(page, T.checkoutButton).click()
    await expect(page.locator('[name="email"]')).toBeVisible()
    await expectNoSeriousA11yIssues(page, `checkout form ${locale}`)
    // Error state: submit the empty form so the error summary is scanned too.
    await page.locator('form button[type="submit"]').first().click()
    await expectNoSeriousA11yIssues(page, `checkout form errors ${locale}`)
  })

  test(`axe: order status and checkout return pages (${locale})`, async ({
    page,
  }) => {
    await page.goto(`/${locale}/order/unknown-ref`)
    await expectNoSeriousA11yIssues(page, `order status ${locale}`)
    await page.goto(`/${locale}/checkout/return`)
    await expectNoSeriousA11yIssues(page, `checkout return ${locale}`)
    await page.goto(`/${locale}/checkout/cancelled`)
    await expectNoSeriousA11yIssues(page, `checkout cancelled ${locale}`)
  })
}
