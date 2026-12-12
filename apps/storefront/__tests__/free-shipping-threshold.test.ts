import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"
import { fill } from "@/i18n/types"
import {
  FREE_SHIPPING_FROM_MINOR,
  SHIPPING_FEE_MINOR,
  freeShippingAmount,
} from "@/lib/shipping"

/** IR-W2-77 L1: the hint's threshold is the backend's D-045 rate. */
describe("free-shipping threshold", () => {
  const backend = readFileSync(
    join(__dirname, "../../backend/src/lib/markets/shipping.ts"),
    "utf8"
  )
  const rate = (market: string) => {
    const m = new RegExp(
      `${market}:\\s*\\{\\s*amount_minor:\\s*\\d+,\\s*free_from_minor:\\s*(\\d+)\\s*\\}`
    ).exec(backend)
    if (!m) throw new Error(`no ${market} rate in the backend file`)
    return Number(m[1])
  }

  it("equals the backend's SHIPPING_RATES free_from_minor per market", () => {
    expect(FREE_SHIPPING_FROM_MINOR.nl).toBe(rate("nl"))
    expect(FREE_SHIPPING_FROM_MINOR.de).toBe(rate("de"))
  })

  it("flat fee equals the backend's amount_minor per market", () => {
    const fee = (market: string) =>
      Number(
        new RegExp(`${market}:\\s*\\{\\s*amount_minor:\\s*(\\d+)`).exec(
          backend
        )?.[1]
      )
    expect(SHIPPING_FEE_MINOR.nl).toBe(fee("nl"))
    expect(SHIPPING_FEE_MINOR.de).toBe(fee("de"))
  })

  it("is filled into the hint, never hard-coded", () => {
    expect(nl.cart.freeShippingHint).toContain("{amount}")
    expect(de.cart.freeShippingHint).toContain("{amount}")
    expect(
      fill(nl.cart.freeShippingHint, { amount: freeShippingAmount("nl") })
    ).toBe("Gratis verzending vanaf € 50")
    expect(
      fill(de.cart.freeShippingHint, { amount: freeShippingAmount("de") })
    ).toBe("Kostenloser Versand ab 50 €")
  })
})
