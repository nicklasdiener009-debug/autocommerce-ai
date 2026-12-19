import { validInputs } from "../../../validation/__fixtures__/inputs"
import { MARGIN_THRESHOLDS } from "../../../validation/commercial/constants"
import { MARGIN_FLOOR_BP } from "../../../pricing/margin-floor"
import type { StoreProfile } from "../../types"
import { packagePrices } from "../package"

/**
 * B130-06: publishing (launch package and launch acceptance, which both run
 * `collectEvidence`) is blocked below the 20 % margin floor and on missing
 * cost. Fixture: NL VAT 21 %, cost 1500, shipping 500, fee 2 % + 25. Gross
 * 3160 gives 2002 bp, gross 3159 gives 1999 bp.
 */

const store = { id: "acstore_a", market: "nl" } as StoreProfile

const at = (amount: string) => {
  const i = validInputs()
  return {
    ...i,
    prices: i.prices.map((p) =>
      p.market === "nl"
        ? { ...p, price: { ...p.price, amount_minor: amount } }
        : p
    ),
  }
}

describe("publish margin floor (B130-06)", () => {
  it("uses one floor constant: 2000 bp, D-030", () => {
    expect(MARGIN_FLOOR_BP).toBe(2000)
    expect(MARGIN_THRESHOLDS.fail_below_bp).toBe(BigInt(MARGIN_FLOOR_BP))
  })

  it("publishes at the smallest price that keeps 20 %", () => {
    const reasons: string[] = []
    const prices = packagePrices(at("3160"), store, reasons)
    expect(reasons).toEqual([])
    expect(prices[0].margin_bp).toBeGreaterThanOrEqual(2000)
  })

  it("blocks one cent below the floor", () => {
    const reasons: string[] = []
    const prices = packagePrices(at("3159"), store, reasons)
    expect(reasons).toContain("margin_below_threshold")
    expect(prices[0].margin_bp).toBeLessThan(2000)
  })

  it("treats a missing supplier cost as a breach", () => {
    const i = validInputs()
    const missing = {
      ...i,
      supplier_variants: i.supplier_variants.map((s) => ({ ...s, cost: null })),
    }
    const reasons: string[] = []
    expect(packagePrices(missing, store, reasons)).toEqual([])
    expect(reasons).toEqual(
      expect.arrayContaining(["margin_unknown", "cost_data_missing"])
    )
  })

  it("treats a missing entered shipping cost as a breach", () => {
    const i = validInputs()
    const missing = {
      ...i,
      cost_inputs: i.cost_inputs.filter(
        (c) => c.kind !== "shipping_cost_minor"
      ),
    }
    const reasons: string[] = []
    expect(packagePrices(missing, store, reasons)).toEqual([])
    expect(reasons).toEqual(
      expect.arrayContaining(["margin_unknown", "cost_data_missing"])
    )
  })
})
