import { loadPriceFloorInput } from "../price-floor"
import { STORE_LAUNCH_MODULE } from "../../../modules/store-launch/setup"

type Price = {
  currency_code: string
  price_list_id: string
  price_set_id: string
  amount: number
  price_rules?: { attribute: string; value: string }[]
}

function scope(opts: {
  stores: { sales_channel_id: string; price_list_id: string }[]
  variants?: { id: string; price_set: { id: string } | null }[]
  prices?: Price[]
}) {
  const listPrices = jest.fn(async () => opts.prices ?? [])
  const graph = jest.fn(async () => ({ data: opts.variants ?? [] }))
  const s: any = {
    resolve: (key: string) => {
      if (key === STORE_LAUNCH_MODULE)
        return { listStores: async () => opts.stores }
      if (key === "pricing") return { listPrices }
      return { graph }
    },
  }
  return { s, listPrices, graph }
}

const cart = (over: Record<string, unknown> = {}) => ({
  sales_channel_id: "sc_a",
  region_id: "reg_nl",
  items: [
    {
      variant_id: "v1",
      quantity: 2,
      unit_price: 12.5,
      adjustments: [{ amount: 1.25 }],
    },
  ],
  shipping_methods: [{ adjustments: [{ amount: 0.5 }] }],
  ...over,
})

describe("loadPriceFloorInput", () => {
  it("converts cart amounts to cents and flags the store cart", async () => {
    const { s } = scope({
      stores: [{ sales_channel_id: "sc_a", price_list_id: "pl_a" }],
    })
    const r = await loadPriceFloorInput(s, cart())
    expect(r.store_cart).toBe(true)
    expect(r.lines).toEqual([
      { variant_id: "v1", quantity: 2, unit_price: 1250, adjustments: [125] },
    ])
    expect(r.shipping_adjustments).toEqual([50])
    expect(r.floors.size).toBe(0)
  })
  it("no stores: nothing to read, no floors, not a store cart", async () => {
    const { s, listPrices, graph } = scope({ stores: [] })
    const r = await loadPriceFloorInput(s, cart())
    expect(r.store_cart).toBe(false)
    expect(r.floors.size).toBe(0)
    expect(graph).not.toHaveBeenCalled()
    expect(listPrices).not.toHaveBeenCalled()
  })
  it("a store cart reads only its own list; the lowest applicable EUR price counts", async () => {
    const { s, listPrices } = scope({
      stores: [
        { sales_channel_id: "sc_a", price_list_id: "pl_a" },
        { sales_channel_id: "sc_b", price_list_id: "pl_b" },
      ],
      variants: [
        { id: "v1", price_set: { id: "ps1" } },
        { id: "v9", price_set: null },
      ],
      prices: [
        {
          currency_code: "eur",
          price_list_id: "pl_a",
          price_set_id: "ps1",
          amount: 15,
        },
        {
          currency_code: "EUR",
          price_list_id: "pl_a",
          price_set_id: "ps1",
          amount: 14,
        },
        // other region: ignored
        {
          currency_code: "eur",
          price_list_id: "pl_a",
          price_set_id: "ps1",
          amount: 1,
          price_rules: [{ attribute: "region_id", value: "reg_de" }],
        },
        // matching region rule: counts
        {
          currency_code: "eur",
          price_list_id: "pl_a",
          price_set_id: "ps1",
          amount: 13.5,
          price_rules: [{ attribute: "region_id", value: "reg_nl" }],
        },
        // not EUR: ignored
        {
          currency_code: "usd",
          price_list_id: "pl_a",
          price_set_id: "ps1",
          amount: 2,
        },
      ],
    })
    const r = await loadPriceFloorInput(s, cart())
    expect((listPrices.mock.calls as any)[0][0].price_list_id).toEqual(["pl_a"])
    expect(r.floors.get("v1")).toBe(1350)
  })
  it("outside the stores the highest store price is the floor", async () => {
    const { s, listPrices } = scope({
      stores: [
        { sales_channel_id: "sc_a", price_list_id: "pl_a" },
        { sales_channel_id: "sc_b", price_list_id: "pl_b" },
      ],
      variants: [{ id: "v1", price_set: { id: "ps1" } }],
      prices: [
        {
          currency_code: "eur",
          price_list_id: "pl_a",
          price_set_id: "ps1",
          amount: 15,
        },
        {
          currency_code: "eur",
          price_list_id: "pl_b",
          price_set_id: "ps1",
          amount: 18,
        },
      ],
    })
    const r = await loadPriceFloorInput(
      s,
      cart({ sales_channel_id: "sc_demo" })
    )
    expect(r.store_cart).toBe(false)
    expect((listPrices.mock.calls as any)[0][0].price_list_id).toEqual([
      "pl_a",
      "pl_b",
    ])
    expect(r.floors.get("v1")).toBe(1800)
  })
  it("a cart without a channel is not a store cart", async () => {
    const { s } = scope({
      stores: [{ sales_channel_id: "sc_a", price_list_id: "pl_a" }],
    })
    const r = await loadPriceFloorInput(
      s,
      cart({ sales_channel_id: undefined })
    )
    expect(r.store_cart).toBe(false)
  })
  it("no priced variants: skips the price read", async () => {
    const { s, listPrices } = scope({
      stores: [{ sales_channel_id: "sc_a", price_list_id: "pl_a" }],
      variants: [{ id: "v1", price_set: null }],
    })
    const r = await loadPriceFloorInput(s, cart())
    expect(listPrices).not.toHaveBeenCalled()
    expect(r.floors.size).toBe(0)
  })
})
