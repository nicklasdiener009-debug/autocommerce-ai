import {
  SHIPPING_RATES,
  shippingOptionPrices,
  shippingPriceMinor,
} from "../shipping"
import { TEST_MARKETS } from "../definitions"

describe("shipping rates (D-045)", () => {
  it("NL 4.95, DE 5.95, free from 50.00", () => {
    expect(SHIPPING_RATES.nl).toEqual({
      amount_minor: 495,
      free_from_minor: 5000,
    })
    expect(SHIPPING_RATES.de).toEqual({
      amount_minor: 595,
      free_from_minor: 5000,
    })
  })
  it("charges below the threshold and nothing at or above it", () => {
    expect(shippingPriceMinor("nl", 4999)).toBe(495)
    expect(shippingPriceMinor("de", 4999)).toBe(595)
    expect(shippingPriceMinor("nl", 5000)).toBe(0)
    expect(shippingPriceMinor("de", 12345)).toBe(0)
    expect(shippingPriceMinor("de", 0)).toBe(595)
  })
  it("builds Medusa price rows in major units with a free-from rule", () => {
    const rows = shippingOptionPrices("de", "reg_de")
    const free = { attribute: "item_total", operator: "gte", value: 50 }
    expect(rows).toContainEqual({ region_id: "reg_de", amount: 5.95 })
    expect(rows).toContainEqual({
      region_id: "reg_de",
      amount: 0,
      rules: [free],
    })
    // the region-less fallback never undercharges: the dearer rate
    expect(rows).toContainEqual({ currency_code: "eur", amount: 5.95 })
    expect(shippingOptionPrices("nl", "reg_nl")).toContainEqual({
      region_id: "reg_nl",
      amount: 4.95,
    })
  })
  it("every market definition names the rate", () => {
    const notes = Object.values(TEST_MARKETS).map((m: any) => m.shipping.note)
    expect(notes.join("|")).toContain("4.95")
    expect(notes.join("|")).toContain("5.95")
  })
})

describe("shipping edges (B184-06)", () => {
  it("free-shipping threshold: one cent below charges, exactly at and above is free", () => {
    for (const c of ["nl", "de"] as const) {
      const rate = SHIPPING_RATES[c]
      expect(shippingPriceMinor(c, rate.free_from_minor - 1)).toBe(
        rate.amount_minor
      )
      expect(shippingPriceMinor(c, rate.free_from_minor)).toBe(0)
      expect(shippingPriceMinor(c, rate.free_from_minor + 1)).toBe(0)
    }
  })
  it("the Medusa free rule starts at the same threshold in major units", () => {
    for (const c of ["nl", "de"] as const) {
      const free = shippingOptionPrices(c, "r").find((p) => p.rules)
      expect(free?.rules?.[0].value).toBe(
        SHIPPING_RATES[c].free_from_minor / 100
      )
      expect(free?.amount).toBe(0)
    }
  })
  it("the price depends on order value only, not on item count or weight (flat rate, no tiers)", () => {
    // 5 items of 9.99 = 49.95 (below) and 1 item of 50.00 (at the threshold)
    expect(shippingPriceMinor("nl", 5 * 999)).toBe(495)
    expect(shippingPriceMinor("nl", 5000)).toBe(0)
  })
  it("a country without a rate is unpurchasable: no price, it throws instead of defaulting to free", () => {
    expect(() => shippingPriceMinor("fr" as any, 100)).toThrow()
    expect(() => shippingOptionPrices("fr" as any, "reg_fr")).toThrow()
  })
  it("every rate and threshold is a positive integer in cents", () => {
    for (const r of Object.values(SHIPPING_RATES)) {
      expect(Number.isInteger(r.amount_minor) && r.amount_minor > 0).toBe(true)
      expect(Number.isInteger(r.free_from_minor) && r.free_from_minor > 0).toBe(
        true
      )
    }
  })
})

describe("shipping VAT (B184-06): the rate is VAT inclusive, net + vat = gross", () => {
  // splitGross is the invoice maths for every line, shipping included.
  const { splitGross } = require("../../invoicing/calc")
  it.each([
    ["nl", 495, 2100, 409, 86],
    ["de", 595, 1900, 500, 95],
  ])("%s %i cents at %i bp", (_c, gross, bp, net, vat) => {
    const r = splitGross(gross, bp)
    expect(r).toEqual({ net_minor: net, vat_minor: vat })
    expect(r.net_minor + r.vat_minor).toBe(gross)
  })
})
