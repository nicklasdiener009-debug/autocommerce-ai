import { checkShippingQuote } from "../shipping-quote"

describe("checkShippingQuote: shipping VAT base", () => {
  it("uses the method amount when the method has no total", () => {
    const ok = checkShippingQuote(
      {
        item_total: 12.95,
        shipping_methods: [{ amount: 4.95, tax_total: 0.86 }],
      },
      "nl"
    )
    expect(ok.ok).toBe(true)
  })

  it("flags a VAT mismatch computed from the amount fallback", () => {
    const bad = checkShippingQuote(
      {
        item_total: 12.95,
        shipping_methods: [{ amount: 4.95, tax_total: 0 }],
      },
      "nl"
    )
    expect(bad).toMatchObject({ ok: false, code: "shipping_vat_mismatch" })
  })
})
