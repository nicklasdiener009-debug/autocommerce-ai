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
  it("threshold boundary is inclusive at 50.00 for both markets (B105-09)", () => {
    for (const c of ["nl", "de"] as const) {
      expect(shippingPriceMinor(c, 4999)).toBe(SHIPPING_RATES[c].amount_minor)
      expect(shippingPriceMinor(c, 5000)).toBe(0)
      expect(shippingPriceMinor(c, 5001)).toBe(0)
    }
    // DE and NL differ only in the rate, never in the threshold
    expect(
      SHIPPING_RATES.de.amount_minor - SHIPPING_RATES.nl.amount_minor
    ).toBe(100)
    expect(SHIPPING_RATES.de.free_from_minor).toBe(
      SHIPPING_RATES.nl.free_from_minor
    )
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
