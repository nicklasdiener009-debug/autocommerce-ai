import { evaluatePriceFloor, type PriceFloorInput } from "../price-floor"

function input(over: Partial<PriceFloorInput> = {}): PriceFloorInput {
  return {
    store_cart: true,
    floors: new Map([["v1", 2500]]),
    lines: [
      { variant_id: "v1", quantity: 2, unit_price: 2500, adjustments: [] },
    ],
    shipping_adjustments: [],
    ...over,
  }
}

describe("evaluatePriceFloor (AG-007-20)", () => {
  it("allows a store cart at the store price", () => {
    expect(evaluatePriceFloor(input())).toBeNull()
  })

  it("allows a price above the store price", () => {
    const lines = [
      { variant_id: "v1", quantity: 1, unit_price: 2600, adjustments: [100] },
    ]
    expect(evaluatePriceFloor(input({ lines }))).toBeNull()
  })

  it("refuses a promotion that takes one cent below the floor", () => {
    const lines = [
      { variant_id: "v1", quantity: 2, unit_price: 2500, adjustments: [1] },
    ]
    expect(evaluatePriceFloor(input({ lines }))).toEqual({
      reason: "below_store_price",
    })
  })

  it("sums several adjustments on a line", () => {
    const lines = [
      {
        variant_id: "v1",
        quantity: 1,
        unit_price: 2600,
        adjustments: [60, 60],
      },
    ]
    expect(evaluatePriceFloor(input({ lines }))?.reason).toBe(
      "below_store_price"
    )
  })

  it("refuses a unit price below the floor without any promotion", () => {
    const lines = [
      { variant_id: "v1", quantity: 1, unit_price: 2000, adjustments: [] },
    ]
    expect(evaluatePriceFloor(input({ lines }))?.reason).toBe(
      "below_store_price"
    )
  })

  it("refuses a store line without a store price (no fallback)", () => {
    const lines = [
      { variant_id: "v2", quantity: 1, unit_price: 9999, adjustments: [] },
    ]
    expect(evaluatePriceFloor(input({ lines }))?.reason).toBe("no_store_price")
  })

  it("refuses a shipping discount in a store cart", () => {
    expect(
      evaluatePriceFloor(input({ shipping_adjustments: [495] }))?.reason
    ).toBe("shipping_discount")
  })

  it("refuses a channel outside the stores below the highest store price", () => {
    const lines = [
      { variant_id: "v1", quantity: 1, unit_price: 1295, adjustments: [] },
    ]
    expect(evaluatePriceFloor(input({ store_cart: false, lines }))).toEqual({
      reason: "undercuts_store",
    })
  })

  it("refuses a promotion outside the stores that undercuts a store", () => {
    const lines = [
      { variant_id: "v1", quantity: 1, unit_price: 3000, adjustments: [501] },
    ]
    expect(
      evaluatePriceFloor(input({ store_cart: false, lines }))?.reason
    ).toBe("undercuts_store")
  })

  it("allows a channel outside the stores at or above every store price", () => {
    const lines = [
      { variant_id: "v1", quantity: 1, unit_price: 2500, adjustments: [] },
    ]
    expect(evaluatePriceFloor(input({ store_cart: false, lines }))).toBeNull()
  })

  it("leaves products without store prices alone outside the stores", () => {
    const lines = [
      { variant_id: "v9", quantity: 1, unit_price: 100, adjustments: [50] },
    ]
    expect(
      evaluatePriceFloor(
        input({ store_cart: false, lines, shipping_adjustments: [495] })
      )
    ).toBeNull()
  })
})
