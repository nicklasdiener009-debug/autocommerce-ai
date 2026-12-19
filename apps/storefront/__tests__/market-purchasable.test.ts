import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { locales } from "@/i18n/config"
import {
  MARKET_SHIPPING_ENABLED,
  isMarketPurchasable,
  purchasableLocales,
} from "@/lib/shipping"

describe("fail-closed markets (B172-06)", () => {
  it("offers NL and DE, hides FR and unknown", () => {
    expect(purchasableLocales(["nl", "de", "fr"])).toEqual(["nl", "de"])
    expect(isMarketPurchasable("fr")).toBe(false)
    expect(isMarketPurchasable("constructor")).toBe(false)
  })
  it("hides a configured but disabled market", () => {
    expect(purchasableLocales(["nl", "fr"], { nl: true, fr: false })).toEqual([
      "nl",
    ])
  })
  it("every shipped locale is offered today", () => {
    expect(purchasableLocales(locales)).toEqual([...locales])
  })
  it("matches the backend enabled flags", () => {
    const backend = readFileSync(
      join(__dirname, "../../backend/src/lib/markets/shipping.ts"),
      "utf8"
    )
    for (const market of Object.keys(MARKET_SHIPPING_ENABLED)) {
      const m = new RegExp(
        `${market}:\\s*\\{[^}]*enabled:\\s*(true|false)`
      ).exec(backend)
      expect(m?.[1] === "true").toBe(MARKET_SHIPPING_ENABLED[market])
    }
  })
})
