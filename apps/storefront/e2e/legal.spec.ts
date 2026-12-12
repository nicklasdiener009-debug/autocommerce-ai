// EU legal wording on checkout and the legal pages (placeholders only).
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
    ])
      await expect(legal.locator(`a[href="/${loc}/legal/${p}"]`)).toBeVisible()
  })

  test(`${loc}: legal pages render a marked placeholder`, async ({ page }) => {
    await page.goto(`/${loc}/legal/withdrawal`)
    await expect(page.getByTestId("legal-body")).toContainText(/\[PLA(CE|TZ)/)
    // Streamed 404: status is 200 once the shell is sent, so assert the content.
    await page.goto(`/${loc}/legal/unknown`)
    await expect(page.getByTestId("legal-body")).toHaveCount(0)
  })
}
