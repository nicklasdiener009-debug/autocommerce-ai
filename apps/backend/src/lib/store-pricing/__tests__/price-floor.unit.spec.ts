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

describe("evaluatePriceFloor boundaries (B114-03)", () => {
  it("allows a promotion that lands exactly on the floor", () => {
    expect(
      evaluatePriceFloor(
        input({
          lines: [
            {
              variant_id: "v1",
              quantity: 2,
              unit_price: 3000,
              adjustments: [1000],
            },
          ],
        })
      )
    ).toBeNull()
  })
  it("a zero shipping adjustment is not a discount", () => {
    expect(evaluatePriceFloor(input({ shipping_adjustments: [0, 0] }))).toBe(
      null
    )
  })
  it("refuses on the first failing line even when later lines are fine", () => {
    const floors = new Map([
      ["v1", 2500],
      ["v2", 1000],
    ])
    expect(
      evaluatePriceFloor(
        input({
          floors,
          lines: [
            { variant_id: "v2", quantity: 1, unit_price: 999, adjustments: [] },
            {
              variant_id: "v1",
              quantity: 1,
              unit_price: 2500,
              adjustments: [],
            },
          ],
        })
      )
    ).toEqual({ reason: "below_store_price" })
  })
  it("outside the stores a shipping discount is allowed", () => {
    expect(
      evaluatePriceFloor(
        input({ store_cart: false, shipping_adjustments: [500] })
      )
    ).toBeNull()
  })
})

describe("loadPriceFloorInput (B114-03)", () => {
  const STORES = [
    { id: "st_a", sales_channel_id: "sc_a", price_list_id: "pl_a" },
    { id: "st_b", sales_channel_id: "sc_b", price_list_id: "pl_b" },
  ]
  function scope(opts: {
    stores?: typeof STORES
    variants?: any[]
    prices?: any[]
  }) {
    const listPrices = jest.fn(async () => opts.prices ?? [])
    const graph = jest.fn(async () => ({
      data: opts.variants ?? [{ id: "v1", price_set: { id: "ps1" } }],
    }))
    const s = {
      resolve: (k: string) => {
        if (k === STORE_LAUNCH_MODULE)
          return { listStores: async () => opts.stores ?? STORES }
        if (k === ContainerRegistrationKeys.QUERY) return { graph }
        if (k === Modules.PRICING) return { listPrices }
        throw new Error(`unexpected ${k}`)
      },
    }
    return { s: s as any, listPrices, graph }
  }
  const price = (o: Record<string, unknown>) => ({
    price_set_id: "ps1",
    currency_code: "eur",
    price_rules: [],
    ...o,
  })
  const cart = (o: Record<string, unknown> = {}) => ({
    sales_channel_id: "sc_a",
    region_id: "reg_de",
    items: [
      {
        variant_id: "v1",
        quantity: 2,
        unit_price: 25,
        adjustments: [{ amount: 1.5 }],
      },
    ],
    shipping_methods: [{ adjustments: [{ amount: 4.99 }] }, {}],
    ...o,
  })

  it("maps lines and shipping adjustments to cents", async () => {
    const { s } = scope({ prices: [] })
    const r = await loadPriceFloorInput(s, cart())
    expect(r.lines).toEqual([
      { variant_id: "v1", quantity: 2, unit_price: 2500, adjustments: [150] },
    ])
    expect(r.shipping_adjustments).toEqual([499])
    expect(r.store_cart).toBe(true)
  })

  it("a store cart reads only its own list and takes the lowest applicable price", async () => {
    const { s, listPrices } = scope({
      prices: [
        price({ price_list_id: "pl_a", amount: 30 }),
        price({ price_list_id: "pl_a", amount: 27.5 }),
        // another region's price is ignored
        price({
          price_list_id: "pl_a",
          amount: 10,
          price_rules: [{ attribute: "region_id", value: "reg_nl" }],
        }),
        // a price for this region counts
        price({
          price_list_id: "pl_a",
          amount: 28,
          price_rules: [{ attribute: "region_id", value: "reg_de" }],
        }),
      ],
    })
    const r = await loadPriceFloorInput(s, cart())
    expect((listPrices.mock.calls[0] as any)[0].price_list_id).toEqual(["pl_a"])
    expect(r.floors.get("v1")).toBe(2750)
  })

  it("outside the stores the highest store price is the floor", async () => {
    const { s, listPrices } = scope({
      prices: [
        price({ price_list_id: "pl_a", amount: 25 }),
        price({ price_list_id: "pl_b", amount: 31 }),
      ],
    })
    const r = await loadPriceFloorInput(s, cart({ sales_channel_id: "sc_new" }))
    expect(r.store_cart).toBe(false)
    expect((listPrices.mock.calls[0] as any)[0].price_list_id).toEqual([
      "pl_a",
      "pl_b",
    ])
    expect(r.floors.get("v1")).toBe(3100)
  })

  it("ignores non-EUR prices, prices without a list and unknown price sets; prefers raw_amount", async () => {
    const { s } = scope({
      prices: [
        price({ price_list_id: "pl_a", amount: 99, currency_code: "usd" }),
        price({ price_list_id: null, amount: 99 }),
        price({ price_list_id: "pl_a", amount: 99, price_set_id: "ps_other" }),
        price({
          price_list_id: "pl_a",
          amount: 1,
          raw_amount: { value: "26.005", precision: 20 },
          currency_code: "EUR",
        }),
      ],
    })
    const r = await loadPriceFloorInput(s, cart())
    expect(r.floors.get("v1")).toBe(2601)
    expect(r.floors.size).toBe(1)
  })

  it("no stores or no lines: no queries, no floors", async () => {
    const a = scope({ stores: [] })
    const r1 = await loadPriceFloorInput(a.s, cart())
    expect(r1.store_cart).toBe(false)
    expect(r1.floors.size).toBe(0)
    expect(a.graph).not.toHaveBeenCalled()
    const b = scope({})
    const r2 = await loadPriceFloorInput(b.s, cart({ items: [] }))
    expect(r2.floors.size).toBe(0)
    expect(b.graph).not.toHaveBeenCalled()
  })

  it("variants without a price set skip the price read", async () => {
    const { s, listPrices } = scope({ variants: [{ id: "v1" }] })
    const r = await loadPriceFloorInput(s, cart())
    expect(listPrices).not.toHaveBeenCalled()
    expect(r.floors.size).toBe(0)
    // a store cart then refuses the line (no fallback price)
    expect(evaluatePriceFloor(r)).toEqual({ reason: "no_store_price" })
  })
})
