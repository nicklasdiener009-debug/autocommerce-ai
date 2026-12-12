import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { CheckoutFormView } from "@/components/CheckoutForm"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import type { CartView } from "@/lib/cart"
import { emptyCheckoutState } from "@/lib/checkout-form"
import { buildCheckoutQuote, type CheckoutQuote } from "@/lib/checkout-quote"

const eur = (amount: number) => ({ amount, currencyCode: "eur" })
const cart = (over: Partial<CartView> = {}): CartView => ({
  id: "cart_1",
  itemCount: 1,
  lines: [],
  subtotal: eur(20),
  shippingTotal: null,
  hasShippingMethod: false,
  taxTotal: eur(3.47),
  total: eur(20),
  ...over,
})
const noop = () => {}

function render(locale: "nl" | "de", quote: CheckoutQuote) {
  const dict = locale === "nl" ? nl : de
  return renderToStaticMarkup(
    <CheckoutFormView
      locale={locale}
      text={dict.checkout}
      legal={dict.legal}
      shownTotalCents={quote.state === "ready" ? 2495 : null}
      quote={quote}
      state={emptyCheckoutState}
      pending={false}
      action={noop}
    />
  )
}

describe("buildCheckoutQuote", () => {
  it("adds the quoted option to the total when no method is stored", () => {
    const q = buildCheckoutQuote(cart(), [
      { id: "so_1", name: "x", amount: 4.95 },
    ])
    expect(q).toMatchObject({
      state: "ready",
      shipping: 4.95,
      total: 24.95,
      free: false,
    })
  })
  it("treats a zero amount as free shipping", () => {
    const q = buildCheckoutQuote(cart({ total: eur(60) }), [
      { id: "so_1", name: "x", amount: 0 },
    ])
    expect(q).toMatchObject({
      state: "ready",
      shipping: 0,
      total: 60,
      free: true,
    })
  })
  it("uses the stored method's totals when present", () => {
    const q = buildCheckoutQuote(
      cart({
        hasShippingMethod: true,
        shippingTotal: eur(4.95),
        total: eur(24.95),
      }),
      null
    )
    expect(q).toMatchObject({ state: "ready", shipping: 4.95, total: 24.95 })
  })
  it.each([
    ["no options", []],
    ["unreadable amount", [{ id: "so_1", name: "x", amount: null }]],
    ["lookup failed", null],
  ])("is pending for %s", (_n, options) => {
    expect(buildCheckoutQuote(cart(), options)).toEqual({ state: "pending" })
  })
  it("is pending when the cart total is unreadable", () => {
    expect(buildCheckoutQuote(cart({ total: null }), [])).toEqual({
      state: "pending",
    })
  })
})

describe("checkout order button summary", () => {
  it.each([
    ["nl", nl],
    ["de", de],
  ] as const)(
    "shows shipping and total before the button (%s)",
    (loc, dict) => {
      const html = render(
        loc,
        buildCheckoutQuote(cart(), [{ id: "a", name: "x", amount: 4.95 }])
      )
      expect(html).toContain(dict.checkout.totalInclShipping)
      expect(html).toContain("checkout-final-shipping")
      expect(html).toContain("checkout-final-total")
      expect(html.indexOf("checkout-final-total")).toBeLessThan(
        html.indexOf("checkout-submit")
      )
      expect(html).not.toMatch(/data-testid="checkout-submit"[^>]*disabled/)
      expect(html).not.toMatch(/disabled=""[^>]*data-testid="checkout-submit"/)
    }
  )
  it.each([
    ["nl", nl],
    ["de", de],
  ] as const)("labels free shipping (%s)", (loc, dict) => {
    const html = render(
      loc,
      buildCheckoutQuote(cart({ total: eur(60) }), [
        { id: "a", name: "x", amount: 0 },
      ])
    )
    expect(html).toContain(dict.checkout.shippingFree)
  })
  it.each([
    ["nl", nl],
    ["de", de],
  ] as const)(
    "disables the button while the quote is pending (%s)",
    (loc, dict) => {
      const html = render(loc, { state: "pending" })
      expect(html).toContain(dict.checkout.shippingPending)
      expect(html).not.toContain("checkout-final-total")
      const btn = html.match(/<button[^>]*checkout-submit[^>]*>/)![0]
      expect(btn).toContain("disabled")
    }
  )
})
