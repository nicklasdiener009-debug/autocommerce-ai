import {
  emailLocale,
  escapeHtml,
  render,
  renderOpsUnreconciled,
  renderOrderConfirmation,
  type OrderEmailData,
} from "../templates"

const order = (locale: OrderEmailData["locale"]): OrderEmailData => ({
  locale,
  display_id: 42,
  currency_code: "eur",
  items: [
    {
      title: "Demo Mok <b>",
      variant_title: "Standaard",
      quantity: 2,
      unit_price: 12.95,
      total: 25.9,
    },
  ],
  subtotal: 25.9,
  shipping_total: 0,
  tax_total: 4.5,
  total: 25.9,
})
const opts = {
  envLabel: "TEST",
  supportContact: "[support contact placeholder]",
}

describe("email templates", () => {
  it("NL: order ref, items, quantities, prices, status and TEST label", () => {
    const r = renderOrderConfirmation(order("nl-NL"), opts)
    expect(r.subject).toBe("[TEST] Bevestiging van je bestelling #42")
    expect(r.text).toContain("Bestelnummer: #42")
    expect(r.text).toContain("Status: Betaald")
    expect(r.text).toMatch(/2 x €\s12,95 = €\s25,90/)
    expect(r.text).toContain("testomgeving")
    expect(r.text).toContain("[support contact placeholder]")
    expect(r.html).toContain("[TEST]")
  })

  it("DE wording and number format", () => {
    const r = renderOrderConfirmation(order("de-DE"), opts)
    expect(r.subject).toBe("[TEST] Bestätigung deiner Bestellung #42")
    expect(r.text).toContain("Status: Bezahlt")
    expect(r.text).toMatch(/2 x 12,95\s€/)
    expect(r.text).toContain("Testumgebung")
  })

  it("escapes HTML and keeps the subject on one line", () => {
    const r = renderOrderConfirmation(order("nl-NL"), {
      ...opts,
      envLabel: "STAGING\r\nBcc: x@example.com",
    })
    expect(r.html).toContain("Demo Mok &lt;b&gt;")
    expect(r.html).not.toContain("<b>")
    expect(r.subject).not.toMatch(/[\r\n]/)
    expect(escapeHtml(`"'&`)).toBe("&quot;&#39;&amp;")
  })

  it("an empty label still shows TEST", () => {
    expect(
      renderOrderConfirmation(order("nl-NL"), { ...opts, envLabel: "" }).subject
    ).toMatch(/^\[TEST\]/)
  })

  it("picks the locale from the order, then the shipping country", () => {
    expect(emailLocale("de-DE", "nl")).toBe("de-DE")
    expect(emailLocale("nl-NL", "de")).toBe("nl-NL")
    expect(emailLocale(null, "de")).toBe("de-DE")
    expect(emailLocale(undefined, undefined)).toBe("nl-NL")
  })

  it("operator alert holds identifiers only", () => {
    const r = renderOpsUnreconciled(
      {
        cart_id: "cart_1",
        payment_session_id: "payses_1",
        payment_id: "pay_1",
        captured_at: null,
        amount: 25.9,
        currency_code: "eur",
        source: "worker",
      },
      opts
    )
    expect(r.subject).toBe("[TEST] Payment captured without an order")
    expect(r.text).toContain("payses_1")
    expect(r.text).not.toMatch(/@/)
  })

  it("unknown templates are refused", () => {
    expect(() => render("nope", {}, opts)).toThrow("ac-mail:unknown_template")
  })
})

describe("email register and coverage", () => {
  it("nl and de use the informal address and no English copy", () => {
    for (const locale of ["nl-NL", "de-DE"] as const) {
      const r = renderOrderConfirmation(order(locale), opts)
      const text = `${r.subject}\n${r.text}`
      expect(text).not.toMatch(/\b(Sie|Ihre?|Ihnen|uw|u)\b/)
      expect(text).not.toMatch(/\b(Thank you|Order number|Subtotal|Shipping)\b/)
      expect(text).not.toMatch(/undefined|\[object/)
    }
  })
})
