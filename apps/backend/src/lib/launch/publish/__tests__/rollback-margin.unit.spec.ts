import { validInputs } from "../../../validation/__fixtures__/inputs"
import type { PublicationEvent, StorePrice, StoreProfile } from "../../types"
import type { LaunchDeps } from "../ports"
import { restoredMarginShortfall, rollback } from "../publish"
import { loadInputs, readState } from "../state"

jest.mock("../state", () => ({
  ...jest.requireActual("../state"),
  loadInputs: jest.fn(),
  readState: jest.fn(),
}))

/**
 * Rollback re-checks the margin of the prices it restores (review C-04,
 * D-032 item 1). Fixture margin: NL gross 4840 -> net 4000, cost 1500,
 * shipping 500, fee 2 % + 25: about 47 %. Gross 3000 -> net 2479,
 * contribution 394: about 16 %, below the 20 % rule.
 */

const store = {
  id: "acstore_a",
  sales_channel_id: "sc_a",
  market: "nl",
} as StoreProfile

const nl = (amount: string, variant_id = "variant_1"): StorePrice => ({
  variant_id,
  market: "nl",
  amount,
  currency: "eur",
  tax_inclusive: true,
})

describe("restoredMarginShortfall", () => {
  it("passes prices that keep the margin with today's costs", () => {
    expect(restoredMarginShortfall(validInputs(), store, [nl("4840")])).toEqual(
      []
    )
  })

  it("names a variant whose restored price is below 20 %", () => {
    expect(restoredMarginShortfall(validInputs(), store, [nl("3000")])).toEqual(
      ["variant_1"]
    )
  })

  it("judges the restored price, not the store's current one", () => {
    const i = validInputs()
    const cheap = {
      ...i,
      prices: i.prices.map((p) =>
        p.market === "nl"
          ? { ...p, price: { ...p.price, amount_minor: "3000" } }
          : p
      ),
    }
    expect(restoredMarginShortfall(cheap, store, [nl("4840")])).toEqual([])
  })

  it("names a variant when costs rose since, or the margin is unknown", () => {
    const i = validInputs()
    const dearer = {
      ...i,
      supplier_variants: i.supplier_variants.map((s) => ({
        ...s,
        cost: { currency: "EUR" as const, amount_minor: "3000" },
      })),
    }
    expect(restoredMarginShortfall(dearer, store, [nl("4840")])).toEqual([
      "variant_1",
    ])
    // No restored row for the market: nothing to compute a margin on.
    expect(restoredMarginShortfall(i, store, [])).toEqual(["variant_1"])
    // An unconfirmed VAT basis leaves the margin unknown.
    expect(
      restoredMarginShortfall(i, store, [
        { ...nl("4840"), tax_inclusive: false },
      ])
    ).toEqual(["variant_1"])
  })
})

describe("rollback margin check", () => {
  const applied = (prices: StorePrice[]): PublicationEvent => ({
    id: "pubevt_2",
    link_id: "splink_1",
    product_id: "prod_1",
    store_id: store.id,
    kind: "publish",
    approval_id: "appr_2",
    status: "applied",
    before: {
      product_status: "published",
      store: { linked: true, prices },
    },
    intended: {
      product_status: "published",
      store: { linked: true, prices: [nl("5200")] },
    },
    after: {
      product_status: "published",
      store: { linked: true, prices: [nl("5200")] },
    },
    actor_type: "admin",
    actor_id: "user_1",
    created_at: "2026-12-11T12:00:00.000Z",
    finished_at: "2026-12-11T12:00:01.000Z",
  })

  function deps(ev: PublicationEvent) {
    const writes = {
      setStorePrices: jest.fn(),
      removeStorePrices: jest.fn(),
      link: jest.fn(),
      unlink: jest.fn(),
      setStatus: jest.fn(),
    }
    const insert = jest.fn(async () => {
      throw new Error("event inserted")
    })
    const d = {
      lock: {
        acquire: jest.fn(async () => undefined),
        release: jest.fn(async () => undefined),
      },
      stores: {
        getPublicationEvent: jest.fn(async () => ev),
        latestAppliedEvents: jest.fn(async () => [ev]),
        getStore: jest.fn(async () => store),
        insertPublicationEvent: insert,
      },
      catalogue: { product: jest.fn(), ...writes },
    } as unknown as LaunchDeps
    return { d, writes, insert }
  }

  beforeEach(() => {
    ;(loadInputs as jest.Mock).mockResolvedValue({
      raw: {},
      inputs: validInputs(),
    })
    ;(readState as jest.Mock).mockResolvedValue({
      product_status: "published",
      store: { linked: true, prices: [nl("5200")] },
    })
  })

  const actor = { actor_type: "admin" as const, actor_id: "user_1" }

  it("refuses a rollback below 20 % with 409 and restores nothing", async () => {
    const { d, writes, insert } = deps(applied([nl("3000")]))
    await expect(
      rollback(d, { event_id: "pubevt_2" }, actor)
    ).rejects.toMatchObject({
      code: "rollback_below_margin",
      status: 409,
      details: { variant_ids: ["variant_1"] },
    })
    expect(insert).not.toHaveBeenCalled()
    for (const w of Object.values(writes)) expect(w).not.toHaveBeenCalled()
    expect(d.lock.release).toHaveBeenCalled()
  })

  it("goes on to record the rollback when the margin holds", async () => {
    const { d, insert } = deps(applied([nl("4840")]))
    await expect(rollback(d, { event_id: "pubevt_2" }, actor)).rejects.toThrow(
      "event inserted"
    )
    expect(insert).toHaveBeenCalledTimes(1)
  })
})
