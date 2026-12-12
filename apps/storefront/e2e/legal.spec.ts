// Legal pages (AG-013-19): reachable in nl and de, linked from footer and
// checkout, no serious axe violations, no discontinued EU ODR link.
// Needs only the built storefront, no payment.
import AxeBuilder from "@axe-core/playwright"
import { expect, test } from "@playwright/test"
import { T, tid } from "./support/testids"
import { addProductFromCatalogue, openCart } from "./support/shop"

const SLUGS = [
  "imprint",
  "terms",
  "privacy",
  "withdrawal",
  "shipping",
  "cookies",
] as const

for (const locale of ["nl", "de"] as const) {
  for (const slug of SLUGS) {
    test(`legal page ${locale}/${slug}: content, draft note, axe`, async ({
      page,
    }) => {
      const res = await page.goto(`/${locale}/legal/${slug}`)
      expect(res?.status()).toBe(200)
      await expect(page.locator("h1")).toBeVisible()
      await expect(tid(page, "legal-draft-note")).toBeVisible()
      expect(
        await page.locator('a[href*="ec.europa.eu/consumers/odr"]').count()
      ).toBe(0)
      const result = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze()
      expect(
        result.violations
          .filter((v) => v.impact === "serious" || v.impact === "critical")
          .map((v) => `${v.id}: ${v.nodes.length}`)
      ).toEqual([])
    })
  }
}

test("footer links every legal page and the withdrawal form is on its page", async ({
  page,
}) => {
  await page.goto("/nl")
  const footer = tid(page, "footer-legal")
  for (const slug of SLUGS) {
    await expect(footer.locator(`a[href="/nl/legal/${slug}"]`)).toBeVisible()
  }
  await footer.locator('a[href="/nl/legal/withdrawal"]').click()
  await expect(page).toHaveURL(/\/nl\/legal\/withdrawal$/)
  await expect(
    page.getByRole("heading", { name: "Modelformulier voor herroeping" })
  ).toBeVisible()
  await page.goto("/de/legal/withdrawal")
  await expect(
    page.getByRole("heading", { name: "Muster-Widerrufsformular" })
  ).toBeVisible()
})

test("checkout links terms, withdrawal, privacy and shipping", async ({
  page,
}) => {
  await addProductFromCatalogue(page, "de")
  await openCart(page)
  await tid(page, T.checkoutButton).click()
  const links = tid(page, "checkout-legal")
  for (const slug of ["terms", "withdrawal", "privacy", "shipping"]) {
    await expect(links.locator(`a[href="/de/legal/${slug}"]`)).toBeVisible()
  }
})

test("sitemap.xml answers and lists legal pages when a base URL is configured", async ({
  request,
}) => {
  const res = await request.get("/sitemap.xml")
  expect(res.status()).toBe(200)
  const body = await res.text()
  if (body.includes("<loc>")) {
    expect(body).toContain("/nl/legal/imprint")
    expect(body).toContain("/de/legal/terms")
  }
})
