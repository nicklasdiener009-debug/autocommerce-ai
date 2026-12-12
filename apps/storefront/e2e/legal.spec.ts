// EU legal wording on checkout and the legal pages (draft texts; counsel review needed).
import AxeBuilder from "@axe-core/playwright"
import { expect, test } from "@playwright/test"
import { T, tid } from "./support/testids"
import { addProductFromCatalogue } from "./support/shop"

const button = {
  nl: "Bestelling met betalingsverplichting",
  de: "Zahlungspflichtig bestellen",
}

for (const loc of ["nl", "de"] as const) {
  test(`${loc}: checkout shows the mandatory order button and legal links`, async ({
    page,
  }) => {
    await addProductFromCatalogue(page, loc)
    await page.goto(`/${loc}/checkout`)
    await expect(tid(page, T.checkoutSubmit)).toHaveText(button[loc])
    const legal = page.getByTestId("checkout-legal")
    for (const p of [
      "terms",
      "privacy",
      "withdrawal",
      "withdrawal-form",
      "imprint",
      "shipping",
    ])
      await expect(legal.locator(`a[href="/${loc}/legal/${p}"]`)).toBeVisible()
  })

  test(`${loc}: legal pages render a marked draft`, async ({ page }) => {
    await page.goto(`/${loc}/legal/withdrawal`)
    await expect(page.getByTestId("legal-body")).toContainText(/\[PLA(CE|TZ)/)
    // Streamed 404: status is 200 once the shell is sent, so assert the content.
    await page.goto(`/${loc}/legal/unknown`)
    await expect(page.getByTestId("legal-body")).toHaveCount(0)
  })
}

const PAGES = [
  "imprint",
  "terms",
  "privacy",
  "withdrawal",
  "withdrawal-form",
  "shipping",
  "cookies",
] as const

for (const loc of ["nl", "de"] as const) {
  for (const slug of PAGES) {
    test(`legal page ${loc}/${slug}: draft note, no ODR link, axe`, async ({
      page,
    }) => {
      const res = await page.goto(`/${loc}/legal/${slug}`)
      expect(res?.status()).toBe(200)
      await expect(page.locator("h1")).toBeVisible()
      await expect(page.getByTestId("legal-draft-note")).toBeVisible()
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

test("footer links the legal pages; the model withdrawal form is on its page", async ({
  page,
}) => {
  await page.goto("/nl")
  const footer = page.getByTestId("footer-legal")
  for (const slug of [
    "terms",
    "privacy",
    "withdrawal",
    "shipping",
    "cookies",
    "imprint",
  ]) {
    await expect(footer.locator(`a[href="/nl/legal/${slug}"]`)).toBeVisible()
  }
  await page.goto("/nl/legal/withdrawal-form")
  await expect(
    page.getByRole("heading", {
      name: "Modelformulier voor herroeping",
      level: 1,
    })
  ).toBeVisible()
  await page.goto("/de/legal/withdrawal-form")
  await expect(
    page.getByRole("heading", { name: "Muster-Widerrufsformular", level: 1 })
  ).toBeVisible()
})

test("sitemap.xml lists the legal pages when indexing is configured", async ({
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
