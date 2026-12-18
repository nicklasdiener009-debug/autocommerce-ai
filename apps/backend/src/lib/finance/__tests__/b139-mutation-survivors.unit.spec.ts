import {
  COST_BEARING_STATUSES,
  stripeKeyMode,
  supplierCostEntry,
} from "../producers"

/** B139-03: kills surviving mutants of finance/producers.ts (key mode, confirmed cost). */
describe("stripeKeyMode is anchored", () => {
  const sk = (p: string) => "sk_" + p + "_" + "a".repeat(20)
  it("only a key that STARTS with a test prefix counts as test", () => {
    expect(stripeKeyMode({ STRIPE_TEST_SECRET_KEY: sk("test") })).toBe("test")
    expect(stripeKeyMode({ STRIPE_TEST_SECRET_KEY: "x" + sk("test") })).toBe(
      "live"
    )
    expect(
      stripeKeyMode({ STRIPE_TEST_SECRET_KEY: "rk_test_" + "b".repeat(20) })
    ).toBe("test")
    expect(stripeKeyMode({ STRIPE_TEST_SECRET_KEY: sk("live") })).toBe("live")
    expect(stripeKeyMode({})).toBe("unconfigured")
    expect(stripeKeyMode({ STRIPE_TEST_SECRET_KEY: "  " })).toBe("unconfigured")
  })
  it("any live key wins over a test key", () => {
    expect(
      stripeKeyMode({
        STRIPE_TEST_SECRET_KEY: sk("test"),
        STRIPE_SECRET_KEY: sk("live"),
      })
    ).toBe("live")
  })
})

describe("supplierCostEntry confirmed cost", () => {
  const so = (cost: unknown) => ({
    id: "so_1",
    store_id: "sc_a",
    order_id: "order_1",
    status: COST_BEARING_STATUSES[0],
    connector_kind: "simulation",
    // Simulate malformed persisted values at the runtime boundary.
    confirmed_cost_minor: cost as number | null,
    currency: "eur",
  })
  it.each([
    [null],
    [undefined],
    [-1],
    [1.5],
    [Number.MAX_SAFE_INTEGER + 1],
    ["12"],
    [NaN],
  ])("skips a missing or unusable cost: %p", (cost) => {
    expect(supplierCostEntry(so(cost), new Date())).toEqual({
      skipped: { ref: "so_1", reason: "no_confirmed_cost" },
    })
  })
  it("records money out as negative and a zero cost as plain 0", () => {
    const pos = supplierCostEntry(so(1250), new Date())
    expect(pos).toMatchObject({ entry: { amount_minor: -1250 } })
    const zero = supplierCostEntry(so(0), new Date())
    expect(zero).toMatchObject({
      entry: { amount_minor: 0, source: "simulation" },
    })
  })
})
