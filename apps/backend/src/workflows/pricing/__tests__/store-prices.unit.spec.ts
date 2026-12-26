import { Modules } from "@medusajs/framework/utils"
import {
  LINK_CHUNK,
  MedusaStorePrices,
  STORE_PRICE_GATEWAY_KEY,
  log,
  resolveStorePrices,
} from "../store-prices"

const setStorePriceIfUnchanged = jest.fn(async (..._a: unknown[]) => undefined)
jest.mock("../../../modules/store-launch/setup", () => ({
  ...jest.requireActual("../../../modules/store-launch/setup"),
  storeSetup: () => ({ setStorePriceIfUnchanged }),
}))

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
      sales_channel_id: null,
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

describe("MedusaStorePrices.write and variantExists", () => {
  it("writes through the store_launch compare-and-set in the store's currency", async () => {
    await new MedusaStorePrices(c([])).write(
      "acstore_a",
      "v1",
      "reg_de",
      2700,
      2500
    )
    expect(setStorePriceIfUnchanged).toHaveBeenCalledWith(
      "acstore_a",
      { variant_id: "v1", amount: 2700, currency: "eur", region_id: "reg_de" },
      2500
    )
  })

  it("maps a compare-and-set mismatch to a pricing 409; other errors pass through", async () => {
    setStorePriceIfUnchanged.mockRejectedValueOnce(
      Object.assign(new Error("x"), {
        code: "price_changed_since_proposal",
      })
    )
    await expect(
      new MedusaStorePrices(c([])).write("acstore_a", "v1", null, 2700, 2500)
    ).rejects.toMatchObject({
      name: "PricingError",
      code: "price_changed_since_proposal",
      status: 409,
    })
    const other = Object.assign(new Error("y"), { code: "store_busy" })
    setStorePriceIfUnchanged.mockRejectedValueOnce(other)
    await expect(
      new MedusaStorePrices(c([])).write("acstore_a", "v1", null, 2700, 2500)
    ).rejects.toBe(other)
  })

  it("checks that a variant exists", async () => {
    expect(await new MedusaStorePrices(c([])).variantExists("v1")).toBe(true)
    expect(await new MedusaStorePrices(c([], null)).variantExists("v1")).toBe(
      false
    )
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

describe("MedusaStorePrices.stores and listPriced (FINAL-03)", () => {
  it("lists every store and the variants priced in the store's own list, same filters as read", async () => {
    const rows = [
      {
        price_set_id: "pset_1",
        currency_code: "eur",
        amount: 25,
        price_rules: [],
      },
      {
        price_set_id: "pset_2",
        currency_code: "eur",
        amount: 30,
        price_rules: [{ attribute: "region_id", value: "reg_nl" }],
      },
      // ignored: tier, other rule, other currency, price set unknown to a variant
      {
        price_set_id: "pset_1",
        currency_code: "eur",
        amount: 1,
        min_quantity: 5,
        price_rules: [],
      },
      {
        price_set_id: "pset_1",
        currency_code: "eur",
        amount: 1,
        price_rules: [{ attribute: "customer_group_id", value: "g" }],
      },
      {
        price_set_id: "pset_1",
        currency_code: "usd",
        amount: 1,
        price_rules: [],
      },
      {
        price_set_id: "pset_9",
        currency_code: "eur",
        amount: 7,
        price_rules: [],
      },
    ]
    const reg = c(rows, null) as any
    const base = reg.resolve
    const links = [
      { variant_id: "v1", price_set_id: "pset_1" },
      { variant_id: "v2", price_set_id: "pset_2" },
      { variant_id: "v3", price_set_id: "pset_other" },
    ]
    const calls: any[] = []
    // L4: only the link rows of the price sets found are read
    const graph = async (q: any) => {
      calls.push(q)
      return {
        data: links.filter((l) =>
          q.filters.price_set_id.includes(l.price_set_id)
        ),
      }
    }
    const container = {
      resolve: (k: string) =>
        k === "query"
          ? { graph }
          : k === "store_launch"
            ? {
                getStore: async () => store,
                listStores: async () => [store],
              }
            : base(k),
    }
    const g = new MedusaStorePrices(container)
    expect(await g.listPriced("acstore_a")).toEqual([
      { variant_id: "v1", region_id: null, amount_minor: 2500 },
      { variant_id: "v2", region_id: "reg_nl", amount_minor: 3000 },
    ])
    expect(calls).toEqual([
      {
        entity: "product_variant_price_set",
        fields: ["variant_id", "price_set_id"],
        filters: { price_set_id: ["pset_1", "pset_2", "pset_9"] },
      },
    ])
    expect(await g.stores()).toEqual([
      expect.objectContaining({ id: "acstore_a", currency: "eur" }),
    ])
  })
})

describe("MedusaStorePrices.listPriced reads links per price set in chunks (IR-W2-273 L4)", () => {
  const rowsFor = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      price_set_id: `pset_${String(i).padStart(4, "0")}`,
      currency_code: "eur",
      amount: 10,
      price_rules: [],
    }))
  const make = (rows: any[], graph: (q: any) => Promise<{ data: any[] }>) => {
    const base = (c(rows, null) as any).resolve
    return new MedusaStorePrices({
      resolve: (k: string) =>
        k === "query"
          ? { graph }
          : k === "store_launch"
            ? { getStore: async () => store, listStores: async () => [store] }
            : base(k),
    })
  }

  it("never scans all variants: one filtered query per chunk, every price set once", async () => {
    const n = LINK_CHUNK * 2 + 1
    const seen: string[] = []
    const calls: any[] = []
    const g = make(rowsFor(n), async (q) => {
      calls.push(q)
      expect(q.entity).toBe("product_variant_price_set")
      expect(q.filters.price_set_id.length).toBeLessThanOrEqual(LINK_CHUNK)
      seen.push(...q.filters.price_set_id)
      return {
        data: q.filters.price_set_id.map((id: string) => ({
          variant_id: `v_${id}`,
          price_set_id: id,
        })),
      }
    })
    const out = await g.listPriced("acstore_a")
    expect(calls).toHaveLength(3)
    expect(new Set(seen).size).toBe(n)
    expect(seen).toHaveLength(n)
    expect(out).toHaveLength(n)
    expect(out[0]).toEqual({
      variant_id: "v_pset_0000",
      region_id: null,
      amount_minor: 1000,
    })
  })

  it("no store prices = no query; a failed link read propagates (fail closed, no partial list)", async () => {
    let called = 0
    const none = make([], async () => {
      called++
      return { data: [] }
    })
    expect(await none.listPriced("acstore_a")).toEqual([])
    expect(called).toBe(0)
    let n = 0
    const failing = make(rowsFor(LINK_CHUNK + 1), async (q) => {
      if (++n === 2) throw new Error("db down")
      return {
        data: q.filters.price_set_id.map((id: string) => ({
          variant_id: `v_${id}`,
          price_set_id: id,
        })),
      }
    })
    await expect(failing.listPriced("acstore_a")).rejects.toThrow("db down")
  })

  it("ignores link rows without a variant id or for a price set it did not ask for", async () => {
    const g = make(rowsFor(1), async () => ({
      data: [
        { variant_id: null, price_set_id: "pset_0000" },
        { variant_id: "v_x", price_set_id: "pset_unknown" },
        { variant_id: "v_ok", price_set_id: "pset_0000" },
      ],
    }))
    expect(await g.listPriced("acstore_a")).toEqual([
      { variant_id: "v_ok", region_id: null, amount_minor: 1000 },
    ])
  })
})
