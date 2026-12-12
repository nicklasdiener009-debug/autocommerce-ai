// Rendered head: hreflang, canonical and JSON-LD (AG-013-15). Needs the
// storefront started with STOREFRONT_SITE_URL and STOREFRONT_INDEXING=1 for the
// "on" checks; with indexing off it asserts that no indexing signals appear.
import { expect, test } from "@playwright/test"

const indexing = process.env.E2E_EXPECT_INDEXING === "1"

for (const loc of ["nl", "de"] as const) {
  test(`${loc}: homepage head matches the indexing switch`, async ({
    page,
  }) => {
    await page.goto(`/${loc}`)
    const robots = await page
      .locator('meta[name="robots"]')
      .getAttribute("content")
    const ld = page.locator('script[type="application/ld+json"]')
    if (indexing) {
      expect(robots).toContain("index")
      expect(robots).not.toContain("noindex")
      const hrefs = await page
        .locator('link[rel="alternate"][hreflang]')
        .evaluateAll((els) =>
          els.map((e) => [e.getAttribute("hreflang"), e.getAttribute("href")])
        )
      expect(hrefs.map((h) => h[0]).sort()).toEqual(
        ["de-DE", "nl-NL", "x-default"].sort()
      )
      const org = JSON.parse((await ld.first().textContent()) ?? "{}")
      expect(org["@type"]).toBe("Organization")
    } else {
      expect(robots).toContain("noindex")
      await expect(ld).toHaveCount(0)
      await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(
        0
      )
    }
  })

  test(`${loc}: product head has Product, Offer and breadcrumb JSON-LD`, async ({
    page,
  }) => {
    await page.goto(`/${loc}`)
    const link = page.locator(`a[href^="/${loc}/products/"]`).first()
    await link.click()
    await page.waitForURL(`**/${loc}/products/**`)
    const ld = page.locator('script[type="application/ld+json"]')
    if (!indexing) {
      await expect(ld).toHaveCount(0)
      return
    }
    const docs = (await ld.allTextContents()).map((t) => JSON.parse(t))
    const types = docs.map((d) => d["@type"]).sort()
    expect(types).toEqual(["BreadcrumbList", "Product"])
    const product = docs.find((d) => d["@type"] === "Product")
    const offer = product.offers.offers?.[0] ?? product.offers
    expect(offer.priceCurrency).toBe("EUR")
    expect(offer.availability).toMatch(/^https:\/\/schema.org\//)
  })
}
