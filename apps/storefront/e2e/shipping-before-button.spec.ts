// B116-03: EU price transparency at the binding order step (B114-15). The
// shipping costs and the total incl. VAT and shipping must be visible, and
// placed above the order button, before the customer can order.
import { expect, test, type Page } from "@playwright/test"
import { T, tid } from "./support/testids"
import { addProductFromCatalogue } from "./support/shop"
import { cartCookies, getCart } from "./support/backend"

const TEXT = {
  nl: { free: "Gratis", total: "Totaal incl. btw en verzendkosten" },
  de: { free: "Kostenlos", total: "Gesamtpreis inkl. MwSt. und Versandkosten" },
} as const

/** "€ 1.234,56" / "1.234,56 €" -> 1234.56 (EUR formatting of nl and de). */
const euros = (s: string): number => {
  const n = Number(s.replace(/[^\d,]/g, "").replace(",", "."))
  expect(Number.isFinite(n), `amount in "${s}"`).toBe(true)
  return n
}

/** True when `a` comes before `b` in the document. */
const before = (page: Page, a: string, b: string) =>
  page.evaluate(
    ([x, y]) => {
      const ea = document.querySelector(`[data-testid="${x}"]`)
      const eb = document.querySelector(`[data-testid="${y}"]`)
      return (
        !!ea &&
        !!eb &&
        !!(ea.compareDocumentPosition(eb) & Node.DOCUMENT_POSITION_FOLLOWING)
      )
    },
    [a, b]
  )

for (const loc of ["nl", "de"] as const) {
  test(`${loc}: shipping and total incl. VAT are shown above the order button`, async ({
    page,
    context,
  }) => {
    await addProductFromCatalogue(page, loc)
    const { cartId } = await cartCookies(context)
    const cart = await getCart(cartId)
    await page.goto(`/${loc}/checkout`)

    const summary = page.getByTestId("checkout-final-summary")
    const shipping = page.getByTestId("checkout-final-shipping")
    const total = page.getByTestId("checkout-final-total")
    const submit = tid(page, T.checkoutSubmit)
    await expect(summary).toBeVisible()
    await expect(page.getByTestId("checkout-shipping-pending")).toHaveCount(0)
    await expect(shipping).toBeVisible()
    await expect(total).toBeVisible()
    await expect(summary).toContainText(TEXT[loc].total)
    await expect(total).toContainText("€")

    // Ready quote: the order button is usable, and it comes after the prices
    // in reading order and on screen.
    await expect(submit).toBeEnabled()
    expect(await before(page, "checkout-final-total", "checkout-submit")).toBe(
      true
    )
    const t = await total.boundingBox()
    const b = await submit.boundingBox()
    expect(
      t && b && t.y + t.height <= b.y + 1,
      "total sits above the button"
    ).toBe(true)

    // The total is the cart total plus the shown shipping (no hidden costs).
    const shipText = (await shipping.innerText()).trim()
    const ship = shipText === TEXT[loc].free ? 0 : euros(shipText)
    expect(ship).toBeGreaterThanOrEqual(0)
    expect(euros(await total.innerText())).toBeCloseTo(cart.total + ship, 2)
  })
}
