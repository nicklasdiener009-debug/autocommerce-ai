import { Modules } from "@medusajs/framework/utils"
import { EXCEPTION_PORT_KEY } from "../../../lib/ops/exception-port"
import {
  MedusaStorePrices,
  openException,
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

describe("openException (B114-03)", () => {
  const input = {
    kind: "pricing_inconsistent",
    severity: "high",
    reason_code: "price_apply_unknown",
    store_id: "acstore_a",
  } as any
  function container(port: unknown) {
    const warn = jest.fn()
    return {
      warn,
      c: {
        resolve: (k: string) => {
          if (k === "logger") return { warn }
          if (k === EXCEPTION_PORT_KEY) {
            if (port instanceof Error) throw port
            return port
          }
          throw new Error(k)
        },
      } as any,
    }
  }
  it("returns the opened exception id", async () => {
    const open = jest.fn(async () => ({ id: "exc_1" }))
    expect(await openException(container({ open }).c, input)).toBe("exc_1")
    expect(open).toHaveBeenCalledWith(input)
  })
  it("a missing, unregistered or malformed port is logged and answers null", async () => {
    for (const port of [undefined, new Error("not registered"), { open: 1 }]) {
      const { c, warn } = container(port)
      expect(await openException(c, input)).toBeNull()
      expect(warn.mock.calls[0][0]).toContain("exception.port_missing")
      expect(warn.mock.calls[0][0]).toContain("price_apply_unknown")
    }
  })
  it("a failing open is logged with its code only and never throws", async () => {
    const { c, warn } = container({
      open: async () => {
        throw Object.assign(new Error("secret detail"), { code: "db_down" })
      },
    })
    expect(await openException(c, input)).toBeNull()
    const line = warn.mock.calls[0][0]
    expect(line).toContain("exception.open_failed")
    expect(line).toContain("db_down")
    expect(line).not.toContain("secret detail")
  })
})
