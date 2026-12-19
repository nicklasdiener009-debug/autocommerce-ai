import {
  SHIPPING_RATES,
  isMarketPurchasable,
  marketBlockReason,
} from "../shipping"
import { marketShippingStatus } from "../../../api/admin/ac/markets/shipping/route"

describe("fail-closed markets (B172-06)", () => {
  it("NL and DE are enabled, FR is not", () => {
    expect(isMarketPurchasable("nl")).toBe(true)
    expect(isMarketPurchasable("DE")).toBe(true)
    expect(isMarketPurchasable("fr")).toBe(false)
    expect(marketBlockReason("fr")).toBe("no_shipping_rate")
  })
  it("a configured but disabled rate is blocked with its own reason", () => {
    const rates = {
      fr: { amount_minor: 695, free_from_minor: 6000, enabled: false },
    }
    expect(isMarketPurchasable("fr", rates)).toBe(false)
    expect(marketBlockReason("fr", rates)).toBe("shipping_rate_disabled")
  })
  it("junk input and prototype keys are never purchasable", () => {
    for (const v of [
      undefined,
      null,
      1,
      "",
      "constructor",
      "__proto__",
      "toString",
    ])
      expect(isMarketPurchasable(v)).toBe(false)
  })
  it("every shipped rate is explicitly enabled or the test must change", () => {
    expect(Object.keys(SHIPPING_RATES).sort()).toEqual(["de", "nl"])
  })
  it("admin status lists FR (region without rate) as disabled with the reason", () => {
    const rows = marketShippingStatus(["nl", "de", "FR"])
    expect(rows).toEqual([
      { country: "de", purchasable: true, reason: null },
      { country: "fr", purchasable: false, reason: "no_shipping_rate" },
      { country: "nl", purchasable: true, reason: null },
    ])
  })
})
