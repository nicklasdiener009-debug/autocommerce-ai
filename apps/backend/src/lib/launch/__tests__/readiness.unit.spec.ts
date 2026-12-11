import { isLaunchReady, readiness } from "../readiness"
import {
  READINESS_CHECKS,
  type ReadinessCheckId,
  type ReadinessInputs,
  type ReadinessStatus,
} from "../types"
import { price, readyInputs, store } from "../__fixtures__/inputs"

/** Every readiness check: a ready, a not-ready and an unknown case (7.2). */

const result = (i: ReadinessInputs, id: ReadinessCheckId) =>
  readiness(i).find((r) => r.check_id === id)!

type Case = [string, Partial<ReadinessInputs>, ReadinessStatus, string | null]

const CASES: Record<ReadinessCheckId, Case[]> = {
  stock_fresh: [
    ["fresh", {}, "ready", null],
    ["stale", { stock_fresh: false }, "not_ready", "stock_stale"],
    ["not known", { stock_fresh: null }, "unknown", "stock_freshness_unknown"],
  ],
  cost_fresh: [
    ["fresh", {}, "ready", null],
    ["stale", { cost_fresh: false }, "not_ready", "cost_stale"],
    ["not known", { cost_fresh: null }, "unknown", "cost_freshness_unknown"],
  ],
  shipping_option: [
    ["every market", {}, "ready", null],
    [
      "two markets, both covered",
      { markets: ["nl", "de"], shipping_option_markets: ["de", "nl"] },
      "ready",
      null,
    ],
    [
      "one market missing",
      { markets: ["nl", "de"], shipping_option_markets: ["nl"] },
      "not_ready",
      "shipping_option_missing",
    ],
    [
      "none at all",
      { shipping_option_markets: [] },
      "not_ready",
      "shipping_option_missing",
    ],
    [
      "not known",
      { shipping_option_markets: null },
      "unknown",
      "shipping_options_unknown",
    ],
    ["no markets", { markets: [] }, "unknown", "markets_unknown"],
  ],
  no_open_duplicate: [
    ["none open", {}, "ready", null],
    [
      "one open",
      { open_duplicate_matches: 1 },
      "not_ready",
      "open_duplicate_match",
    ],
    [
      "not known",
      { open_duplicate_matches: null },
      "unknown",
      "duplicate_matches_unknown",
    ],
    [
      "not a count",
      { open_duplicate_matches: -1 },
      "unknown",
      "duplicate_matches_unknown",
    ],
  ],
  store_setup: [
    ["passes", {}, "ready", null],
    ["fails", { store_setup_ok: false }, "not_ready", "store_misconfigured"],
    ["not checked", { store_setup_ok: null }, "unknown", "store_setup_unknown"],
  ],
  store_restarted: [
    ["restarted", {}, "ready", null],
    [
      "restart pending",
      { store: store({ restart_required: true }) },
      "not_ready",
      "restart_required",
    ],
    [
      "not known",
      { store: store({ restart_required: undefined as unknown as boolean }) },
      "unknown",
      "store_unknown",
    ],
  ],
  publication_enabled: [
    ["switch on", {}, "ready", null],
    [
      "switch off",
      { store: store({ publication_enabled: false }) },
      "not_ready",
      "publication_disabled",
    ],
    [
      "not known",
      { store: store({ publication_enabled: null as unknown as boolean }) },
      "unknown",
      "store_unknown",
    ],
  ],
  store_prices_complete: [
    ["every variant and market", {}, "ready", null],
    [
      "extra rows of other variants or markets",
      {
        prices: [
          price("variant_1", "2500"),
          price("variant_2", "3000"),
          price("variant_9", "100"),
          price("variant_1", "2700", "de"),
        ],
      },
      "ready",
      null,
    ],
    [
      "same row twice",
      {
        prices: [
          price("variant_1", "2500"),
          price("variant_1", "2500"),
          price("variant_2", "3000"),
        ],
      },
      "ready",
      null,
    ],
    [
      "one variant without a store price",
      { prices: [price("variant_1", "2500")] },
      "not_ready",
      "store_price_missing",
    ],
    [
      "one market without a store price",
      { markets: ["nl", "de"], shipping_option_markets: ["nl", "de"] },
      "not_ready",
      "store_price_missing",
    ],
    [
      "zero amount",
      { prices: [price("variant_1", "0"), price("variant_2", "3000")] },
      "not_ready",
      "store_price_invalid",
    ],
    [
      "decimal amount",
      { prices: [price("variant_1", "25.00"), price("variant_2", "3000")] },
      "not_ready",
      "store_price_invalid",
    ],
    [
      "other currency",
      {
        prices: [
          { ...price("variant_1", "2500"), currency: "usd" as "eur" },
          price("variant_2", "3000"),
        ],
      },
      "not_ready",
      "store_price_invalid",
    ],
    [
      "two different rows for one pair",
      {
        prices: [
          price("variant_1", "2500"),
          price("variant_1", "2600"),
          price("variant_2", "3000"),
        ],
      },
      "not_ready",
      "store_price_ambiguous",
    ],
    ["no variants", { variant_ids: [] }, "unknown", "variants_unknown"],
    ["no markets", { markets: [] }, "unknown", "markets_unknown"],
    [
      "prices not read",
      { prices: null as unknown as [] },
      "unknown",
      "store_prices_unknown",
    ],
  ],
}

describe("readiness", () => {
  it("returns one result per check, in the contract's order", () => {
    expect(readiness(readyInputs()).map((r) => r.check_id)).toEqual([
      ...READINESS_CHECKS,
    ])
  })

  it("the fixture is ready on every check", () => {
    const results = readiness(readyInputs())
    expect(
      results.every((r) => r.status === "ready" && r.reason === null)
    ).toBe(true)
    expect(isLaunchReady(results)).toBe(true)
  })

  for (const id of READINESS_CHECKS) {
    describe(id, () => {
      const statuses = new Set(CASES[id].map(([, , s]) => s))
      it("has a ready, a not-ready and an unknown case", () => {
        expect(statuses).toEqual(new Set(["ready", "not_ready", "unknown"]))
      })
      it.each(CASES[id])("%s", (_name, patch, status, reason) => {
        const r = result(readyInputs(patch), id)
        expect(r).toEqual({ check_id: id, status, reason })
        if (status !== "ready")
          expect(isLaunchReady(readiness(readyInputs(patch)))).toBe(false)
      })
    })
  }

  it("a missing store makes the store checks unknown", () => {
    const i = readyInputs({
      store: undefined as unknown as ReturnType<typeof store>,
    })
    expect(result(i, "store_restarted").status).toBe("unknown")
    expect(result(i, "publication_enabled").status).toBe("unknown")
  })
})

describe("isLaunchReady", () => {
  const ok = readiness(readyInputs())

  it("refuses a missing check", () => {
    expect(isLaunchReady(ok.slice(1))).toBe(false)
  })

  it("refuses a duplicated check in place of another", () => {
    expect(isLaunchReady([...ok.slice(1), ok[1]])).toBe(false)
  })

  it("refuses unknown", () => {
    expect(
      isLaunchReady(
        ok.map((r, n) => (n === 0 ? { ...r, status: "unknown" as const } : r))
      )
    ).toBe(false)
  })

  it("does not depend on the order of results", () => {
    expect(isLaunchReady([...ok].reverse())).toBe(true)
  })
})
