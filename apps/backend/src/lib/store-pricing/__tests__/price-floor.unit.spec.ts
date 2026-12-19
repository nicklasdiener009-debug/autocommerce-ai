import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { STORE_LAUNCH_MODULE } from "../../../modules/store-launch/setup"
import {
  evaluatePriceFloor,
  loadPriceFloorInput,
  type PriceFloorInput,
} from "../price-floor"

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

describe("loadPriceFloorInput sellers (B140-08)", () => {
  const stores = [
    {
      id: "s_a",
      market: "nl",
      currency: "eur",
      sales_channel_id: "sc_a",
      price_list_id: "pl_a",
    },
    {
      id: "s_b",
      market: "de",
      currency: "eur",
      sales_channel_id: "sc_b",
      price_list_id: "pl_b",
    },
  ]
  const prices = [
    {
      price_list_id: "pl_a",
      price_set_id: "ps1",
      currency_code: "eur",
      amount: 30,
      price_rules: [],
    },
    {
      price_list_id: "pl_b",
      price_set_id: "ps1",
      currency_code: "eur",
      amount: 32,
      price_rules: [],
    },
    {
      price_list_id: "pl_b",
      price_set_id: "ps2",
      currency_code: "eur",
      amount: 10,
      price_rules: [{ attribute: "region_id", value: "reg_other" }],
    },
  ]
  const scope = {
    resolve: (k: string) => {
      if (k === STORE_LAUNCH_MODULE) return { listStores: async () => stores }
      if (k === ContainerRegistrationKeys.QUERY)
        return {
          graph: async () => ({
            data: [
              { id: "v1", price_set: { id: "ps1" } },
              { id: "v2", price_set: { id: "ps2" } },
            ],
          }),
        }
      if (k === Modules.PRICING) return { listPrices: async () => prices }
      throw new Error(k)
    },
  } as any
  const cart = (sales_channel_id: string | null) => ({
    sales_channel_id,
    region_id: "reg_eu",
    items: [
      { variant_id: "v1", quantity: 1, unit_price: 40, adjustments: [] },
      { variant_id: "v2", quantity: 1, unit_price: 40, adjustments: [] },
    ],
    shipping_methods: [],
  })

  it("lists the selling stores per variant outside a store channel", async () => {
    const got = await loadPriceFloorInput(scope, cart("sc_demo"))
    expect(got.store).toBeNull()
    expect(
      got.sellers
        ?.get("v1")
        ?.map((s) => s.id)
        .sort()
    ).toEqual(["s_a", "s_b"])
    expect(got.sellers?.get("v1")?.[0]).toEqual(
      expect.objectContaining({ market: expect.any(String), currency: "eur" })
    )
    // A price for another region does not make the store a seller here.
    expect(got.sellers?.has("v2")).toBe(false)
    expect((await loadPriceFloorInput(scope, cart(null))).sellers?.size).toBe(1)
  })

  it("leaves sellers empty in a store cart (its own store is judged)", async () => {
    const got = await loadPriceFloorInput(scope, cart("sc_a"))
    expect(got.store).toEqual({ id: "s_a", market: "nl", currency: "eur" })
    expect(got.sellers?.size).toBe(0)
  })
})
