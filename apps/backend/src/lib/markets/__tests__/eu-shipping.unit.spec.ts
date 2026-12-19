import {
  EU_COUNTRY_CODES,
  EU_SHIPPING,
  quoteShipping,
  vatInGrossMinor,
} from "../eu-shipping"
import { SHIPPING_RATES } from "../shipping"

const EU27 = [
  "at",
  "be",
  "bg",
  "hr",
  "cy",
  "cz",
  "dk",
  "ee",
  "fi",
  "fr",
  "de",
  "gr",
  "hu",
  "ie",
  "it",
  "lv",
  "lt",
  "lu",
  "mt",
  "nl",
  "pl",
  "pt",
  "ro",
  "sk",
  "si",
  "es",
  "se",
]

describe("EU shipping table", () => {
  it("covers exactly the 27 member states", () => {
    expect([...EU_COUNTRY_CODES].sort()).toEqual([...EU27].sort())
  })
  it.each(EU27)("%s has sane rate, threshold and VAT", (c) => {
    const r = EU_SHIPPING[c]
    expect(Number.isInteger(r.amount_minor)).toBe(true)
    expect(r.amount_minor).toBeGreaterThan(0)
    expect(r.free_from_minor).toBeGreaterThan(r.amount_minor)
    expect(r.vat_bp).toBeGreaterThanOrEqual(1500)
    expect(r.vat_bp).toBeLessThanOrEqual(2800)
  })
  it("only NL and DE are enabled and match D-045", () => {
    expect(EU27.filter((c) => EU_SHIPPING[c].enabled).sort()).toEqual([
      "de",
      "nl",
    ])
    expect(EU_SHIPPING.nl.amount_minor).toBe(SHIPPING_RATES.nl.amount_minor)
    expect(EU_SHIPPING.de.free_from_minor).toBe(
      SHIPPING_RATES.de.free_from_minor
    )
  })
  it("quotes with threshold and VAT on shipping", () => {
    expect(quoteShipping("nl", 4999)).toEqual({
      ok: true,
      country: "nl",
      price_minor: 495,
      vat_minor: 86,
    })
    expect(quoteShipping("DE", 4999)).toMatchObject({
      price_minor: 595,
      vat_minor: 95,
    })
    expect(quoteShipping("nl", 5000)).toMatchObject({
      price_minor: 0,
      vat_minor: 0,
    })
  })
  it.each(EU27.filter((c) => c !== "nl" && c !== "de"))(
    "%s is refused until enabled, with nl and de text",
    (c) => {
      const q = quoteShipping(c, 1000)
      expect(q.ok).toBe(false)
      if (!q.ok) {
        expect(q.code).toBe("unsupported_country")
        expect(q.message.nl).toMatch(/verzenden/)
        expect(q.message.de).toMatch(/liefern/)
      }
    }
  )
  it.each(["gb", "us", "", "xx", "__proto__", "constructor", "nld"])(
    "refuses %p",
    (c) => expect(quoteShipping(c, 9999).ok).toBe(false)
  )
  it("vat extraction rounds at the cent", () => {
    expect(vatInGrossMinor(0, 2100)).toBe(0)
    expect(vatInGrossMinor(121, 2100)).toBe(21)
    expect(vatInGrossMinor(595, 1900)).toBe(95)
  })
})
