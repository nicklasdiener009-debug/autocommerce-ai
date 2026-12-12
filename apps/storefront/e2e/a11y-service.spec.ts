// B114-07: axe on the pages that need a real order (order status, cancel and
// return forms, the outcome after sending) and a keyboard-only checkout path,
// in nl and de, at 375 px and 1280 px (run under the desktop and mobile
// projects). Needs the self-service fixtures (support/self-service.ts), not Stripe.
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import type { Locale } from "./support/env"
import {
  SERVICE_ENV_READY,
  admins,
  fakeEmail,
  giveOrderLink,
  seedOrder,
} from "./support/self-service"
import { addProductFromCatalogue, openCart } from "./support/shop"
import { T, tid } from "./support/testids"

test.skip(!SERVICE_ENV_READY, "needs AC_E2E_FIXTURES and E2E_MAIL_CATCHER_FILE")

async function scan(page: Page, name: string) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze()
  const bad = result.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical" || v.id === "region" || v.id.startsWith("landmark"))
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`)
  expect(bad, `axe violations on ${name}`).toEqual([])
}

for (const locale of ["nl", "de"] as Locale[]) {
  test(`axe: order status and self-service (${locale})`, async ({ browser }, info) => {
    const a = await admins()
    const order = seedOrder(a.store, fakeEmail("a11y"), false)
    const context = await browser.newContext({
      ...info.project.use,
      locale: locale === "nl" ? "nl-NL" : "de-DE",
    })
    const page = await context.newPage()
    try {
      await giveOrderLink(context, order)
      for (const path of [
        `/${locale}/order/${order.order_ref}`,
        `/${locale}/order/${order.order_ref}/request/cancel`,
        `/${locale}/order/${order.order_ref}/request/return`,
        `/${locale}/service/cancel?order=${order.order_ref}`,
        `/${locale}/service/return?order=${order.order_ref}`,
        `/${locale}/service/privacy`,
      ]) {
        await page.goto(path)
        await expect(page.locator("main h1").first()).toBeVisible()
        await scan(page, `${locale} ${path}`)
      }
      // Outcome message after sending a cancel request.
      await page.goto(`/${locale}/service/cancel?order=${order.order_ref}`)
      await page.locator("#svc-display_id").fill(String(order.display_id))
      await page.locator("#svc-email").fill(order.email)
      await tid(page, T.serviceSubmit).click()
      await expect(tid(page, T.serviceOutcome).locator("[data-outcome]")).toBeVisible()
      await scan(page, `${locale} cancel outcome`)
    } finally {
      await context.close()
    }
  })

  test(`keyboard only: cart to checkout validation (${locale})`, async ({ page }) => {
    await addProductFromCatalogue(page, locale)
    await openCart(page)
    // Reach the checkout link with Tab only, open it with Enter.
    const link = tid(page, T.checkoutButton)
    for (let i = 0; i < 60; i++) {
      if (await link.evaluate((el) => el === document.activeElement)) break
      await page.keyboard.press("Tab")
    }
    await expect(link).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(page.locator('[name="email"]')).toBeVisible()
    // Tab through every control of the form; each focus is visible and in DOM order.
    await page.locator('[name="email"]').focus()
    const order: string[] = []
    for (let i = 0; i < 30; i++) {
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        if (!el) return null
        const cs = getComputedStyle(el)
        const visible =
          cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0 || cs.boxShadow !== "none"
        return { name: el.getAttribute("name") ?? el.getAttribute("data-testid") ?? el.tagName, visible }
      })
      expect(info?.visible, `focus indicator on ${info?.name}`).toBe(true)
      order.push(info!.name)
      if (info!.name === "checkout-submit") break
      await page.keyboard.press("Tab")
    }
    expect(order.slice(0, 7)).toEqual([
      "email", "first_name", "last_name", "address_1", "address_2", "postal_code", "city",
    ])
    expect(order.at(-1)).toBe("checkout-submit")
    // Submit with the keyboard: the error summary takes focus (or links into it).
    await page.keyboard.press("Enter")
    await expect(tid(page, T.checkoutError).first()).toBeVisible()
    await scan(page, `${locale} checkout errors (keyboard)`)
  })
}
