/**
 * B141-01: one shipping quote from the cart to the ledger, to the cent.
 * Medusa is modelled as it prices a tax-inclusive cart: the option's price
 * rows (shippingOptionPrices, the seed's rows) evaluated against the cart's
 * item_total, inclusive VAT taken out of the gross at the region rate, the
 * cart total = item_total + shipping total, the payment collection and the
 * Stripe amount = toCents(total), the order and the ledger's capture reference
 * = the captured Stripe amount.
 */
import fc from "fast-check"
import { checkShippingQuote } from "../shipping-quote"
import {
  EU_SHIPPING,
  quoteShipping,
  vatInGrossMinor,
} from "../../markets/eu-shipping"
import { shippingOptionPrices, majorUnits } from "../../markets/shipping"
import { toCents, fromCents } from "../../../modules/stripe-checkout/money"

/** Medusa's choice: region rows, the rule-matching row wins over the plain one. */
function medusaShippingAmount(
  country: "nl" | "de",
  item_total_major: number
): number {
  const rows = shippingOptionPrices(country, "reg_x").filter(
    (r) => "region_id" in r
  )
  const ruled = rows.find(
    (r) =>
      r.rules?.length && r.rules.every((rule) => item_total_major >= rule.value)
  )
  const match = ruled ?? rows.find((r) => !r.rules?.length)!
  return match.amount
}

/** Inclusive tax as a decimal string with 6 places (BigNumber stand-in). */
function inclusiveTax(gross_minor: number, vat_bp: number): string {
  // tax = gross * bp / (10000 + bp), in micro-cents, truncated like a
  // 6-place decimal; toCents then rounds at the third decimal.
  const micro =
    (BigInt(gross_minor) * BigInt(vat_bp) * 10000n) / BigInt(10000 + vat_bp)
  const s = micro.toString().padStart(7, "0")
  return `${s.slice(0, -6)}.${s.slice(-6)}`
}

const country = fc.constantFrom("nl" as const, "de" as const)
const itemCents = fc.oneof(
  fc.integer({ min: 1, max: 200_000 }),
  fc.integer({ min: 4990, max: 5010 })
)

describe("shipping quote: cart -> total -> Stripe -> order -> ledger", () => {
  it("every step carries the same shipping cents and VAT", () => {
    fc.assert(
      fc.property(country, itemCents, (c, items) => {
        const quote = quoteShipping(c, items)
        if (!quote.ok) {
          return false
        }
        // Cart: Medusa's shipping method from the seeded price rows.
        const amount = medusaShippingAmount(c, items / 100)
        const taxStr = inclusiveTax(toCents(amount), EU_SHIPPING[c].vat_bp)
        const cart = {
          item_total: fromCents(items),
          shipping_methods: [{ amount, total: amount, tax_total: taxStr }],
        }
        const check = checkShippingQuote(cart, c)
        expect(check.ok).toBe(true)
        expect(toCents(amount)).toBe(quote.price_minor)
        expect(toCents(taxStr)).toBe(quote.vat_minor)
        // Cart total, payment collection, Stripe amount, order, ledger ref.
        const total = toCents(fromCents(items)) + toCents(amount)
        const stripeCents = toCents(fromCents(items + toCents(amount)))
        expect(stripeCents).toBe(total)
        expect(stripeCents).toBe(items + quote.price_minor)
        const ledgerCaptureRef = stripeCents
        expect(ledgerCaptureRef - items).toBe(quote.price_minor)
        return true
      }),
      { numRuns: 2000 }
    )
  })

  it("threshold edge: 49.99 pays, 50.00 and 50.01 ship free (NL and DE)", () => {
    for (const c of ["nl", "de"] as const) {
      const paid = EU_SHIPPING[c].amount_minor
      expect(quoteShipping(c, 4999)).toMatchObject({ price_minor: paid })
      expect(quoteShipping(c, 5000)).toMatchObject({
        price_minor: 0,
        vat_minor: 0,
      })
      expect(quoteShipping(c, 5001)).toMatchObject({ price_minor: 0 })
      expect(toCents(medusaShippingAmount(c, 49.99))).toBe(paid)
      expect(medusaShippingAmount(c, 50)).toBe(0)
    }
    expect(quoteShipping("nl", 4999)).toMatchObject({
      price_minor: 495,
      vat_minor: 86,
    })
    expect(quoteShipping("de", 4999)).toMatchObject({
      price_minor: 595,
      vat_minor: 95,
    })
  })

  it("the seed's rows and the quote use the same rate and threshold", () => {
    for (const c of ["nl", "de"] as const) {
      const rows = shippingOptionPrices(c, "reg_x")
      const region = rows.filter((r) => "region_id" in r)
      expect(region.map((r) => r.amount).sort()).toEqual(
        [0, majorUnits(EU_SHIPPING[c].amount_minor)].sort()
      )
      expect(region.find((r) => r.rules)?.rules?.[0].value).toBe(
        majorUnits(EU_SHIPPING[c].free_from_minor)
      )
    }
  })
})

describe("checkShippingQuote", () => {
  const nl = (over: Record<string, any> = {}) => ({
    item_total: 12.95,
    shipping_methods: [{ amount: 4.95, total: 4.95, tax_total: 0.86, ...over }],
  })

  it("accepts the quote", () => {
    expect(checkShippingQuote(nl(), "nl")).toMatchObject({ ok: true })
  })

  it("refuses another price, naming both amounts in cents", () => {
    expect(checkShippingQuote(nl({ amount: 5.95, total: 5.95 }), "nl")).toEqual(
      {
        ok: false,
        code: "shipping_price_changed",
        expected_minor: 495,
        actual_minor: 595,
      }
    )
  })

  it("a missing shipping method or tax counts as 0, never as the quote", () => {
    expect(checkShippingQuote({ item_total: 12.95 }, "nl")).toMatchObject({
      code: "shipping_price_changed",
      actual_minor: 0,
    })
    expect(checkShippingQuote(nl({ tax_total: null }), "nl")).toMatchObject({
      code: "shipping_vat_mismatch",
      expected_minor: 86,
      actual_minor: 0,
    })
  })

  it("VAT follows what is charged after a shipping promotion", () => {
    expect(
      checkShippingQuote(nl({ total: 2.0, tax_total: 0.35 }), "nl")
    ).toMatchObject({ ok: true })
    expect(vatInGrossMinor(200, 2100)).toBe(35)
  })

  it("unknown, non-EU and not yet enabled countries are refused", () => {
    for (const c of ["fr", "us", "", "NLX"]) {
      expect(checkShippingQuote(nl(), c)).toMatchObject({
        ok: false,
        code: "unsupported_country",
      })
    }
  })
})
