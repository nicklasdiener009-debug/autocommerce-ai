import { Modules } from "@medusajs/framework/utils"
import {
  MedusaStorePrices,
  STORE_PRICE_GATEWAY_KEY,
  log,
  resolveStorePrices,
} from "../store-prices"

const store = {
  id: "acstore_a",
  market: "nl",
  currency: "eur",
  price_list_id: "plist_a",
}
function c(
  rows: any[],
  variant: any = { id: "v1", price_set: { id: "pset_1" } }
) {
  const calls: any[] = []
  const reg: Record<string, unknown> = {
    store_launch: { getStore: async () => store },
    query: { graph: async () => ({ data: variant ? [variant] : [] }) },
    [Modules.PRICING]: {
      listPrices: async (f: unknown, cfg: unknown) => {
        calls.push([f, cfg])
        return rows
      },
    },
  }
  return { resolve: (k: string) => reg[k], calls }
}
const row = (over: Record<string, unknown> = {}) => ({
  currency_code: "eur",
  min_quantity: null,
  max_quantity: null,
  amount: 25,
  raw_amount: { value: "25.95" },
  price_rules: [],
  ...over,
})

describe("MedusaStorePrices.read", () => {
  it("reads the store list's row for the variant and region in minor units", async () => {
    const k = c([
      row(),
      row({
        raw_amount: { value: "27" },
        price_rules: [{ attribute: "region_id", value: "reg_de" }],
      }),
    ])
    const g = new MedusaStorePrices(k)
    expect(await g.read("acstore_a", "v1", null)).toBe(2595)
    expect(await g.read("acstore_a", "v1", "reg_de")).toBe(2700)
    expect(k.calls[0][0]).toEqual({
      price_list_id: ["plist_a"],
      price_set_id: ["pset_1"],
    })
    expect(await g.store("acstore_a")).toEqual({
      id: "acstore_a",
      market: "nl",
      currency: "eur",
    })
  })

  it("ignores tiers, other rules and currencies; falls back to amount; null when none or ambiguous", async () => {
    const g = (rows: any[]) => new MedusaStorePrices(c(rows))
    expect(
      await g([row({ min_quantity: 2 })]).read("acstore_a", "v1", null)
    ).toBeNull()
    expect(
      await g([
        row({ price_rules: [{ attribute: "customer_group_id", value: "x" }] }),
      ]).read("acstore_a", "v1", null)
    ).toBeNull()
    expect(
      await g([row({ currency_code: "usd" })]).read("acstore_a", "v1", null)
    ).toBeNull()
    expect(await g([row(), row()]).read("acstore_a", "v1", null)).toBeNull()
    expect(
      await g([row({ raw_amount: undefined, amount: 19.5 })]).read(
        "acstore_a",
        "v1",
        null
      )
    ).toBe(1950)
    expect(
      await new MedusaStorePrices(c([row()], null)).read(
        "acstore_a",
        "v1",
        null
      )
    ).toBeNull()
  })

  it("409 for an amount that is not minor units", async () => {
    await expect(
      new MedusaStorePrices(c([row({ raw_amount: { value: "1.234" } })])).read(
        "acstore_a",
        "v1",
        null
      )
    ).rejects.toMatchObject({ code: "store_price_unreadable" })
  })
})

describe("resolveStorePrices and log", () => {
  it("uses a bound gateway, else Medusa", () => {
    const bound = {
      read: async () => 1,
      write: async () => undefined,
      store: async () => store,
    }
    expect(
      resolveStorePrices({
        resolve: (k) => (k === STORE_PRICE_GATEWAY_KEY ? bound : undefined),
      })
    ).toBe(bound)
    expect(
      resolveStorePrices({
        resolve: () => {
          throw new Error("x")
        },
      })
    ).toBeInstanceOf(MedusaStorePrices)
  })

  it("never throws without a logger", () => {
    expect(() =>
      log(
        {
          resolve: () => {
            throw new Error("x")
          },
        },
        "e",
        {}
      )
    ).not.toThrow()
  })
})
