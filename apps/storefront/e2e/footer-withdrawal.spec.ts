// B116-03: electronic withdrawal function reachable from every page (B113-01,
// EU consumer rules): a footer link in nl and de that opens the return form.
import { expect, test } from "@playwright/test"

const LINK = { nl: "Overeenkomst herroepen", de: "Vertrag widerrufen" } as const

for (const loc of ["nl", "de"] as const) {
  test(`${loc}: footer has a withdrawal link to the return form on every page`, async ({
    page,
  }) => {
    for (const path of [`/${loc}`, `/${loc}/legal/withdrawal`]) {
      await page.goto(path)
      const link = page.getByTestId("footer-withdraw")
      await expect(link, `withdrawal link on ${path}`).toBeVisible()
      await expect(link).toHaveText(LINK[loc])
      await expect(link).toHaveAttribute("href", `/${loc}/service/return`)
    }
    await page.getByTestId("footer-withdraw").click()
    await expect(page).toHaveURL(new RegExp(`/${loc}/service/return$`))
    await expect(page.locator("form").first()).toBeVisible()
  })
}
