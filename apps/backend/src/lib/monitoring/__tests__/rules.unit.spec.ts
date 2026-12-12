import { freshnessOf, monitor, productStoreFindings } from "../rules"
import type { FreshnessInputs } from "../types"
import { clean, cleanLink } from "./fixtures"

/** AG-007-08 acceptance 1: a positive and a negative case per finding. */

const codes = (p: Parameters<typeof productStoreFindings>[0]) =>
  productStoreFindings(p).map((f) => f.code)

describe("productStoreFindings", () => {
  it("reports nothing for a clean live product", () => {
    expect(productStoreFindings(clean())).toEqual([])
  })

  it("reports nothing for a product published in no store", () => {
    const broken = {
      prices: [],
      links: [{ ...cleanLink(), eligible: false, stock: "stale" as const }],
      setup_problems: ["price_list_missing"],
    }
    expect(productStoreFindings(clean({ ...broken, linked: false }))).toEqual(
      []
    )
    expect(
      productStoreFindings(clean({ ...broken, published: false }))
    ).toEqual([])
    expect(monitor([])).toEqual([])
  })

  describe("store_misconfigured (high)", () => {
    it("positive: setup problems, or a setup that could not be read", () => {
      expect(
        productStoreFindings(
          clean({
            setup_problems: [
              "publishable_key_other_channel",
              "price_list_not_active",
            ],
          })
        )
      ).toEqual([
        {
          code: "store_misconfigured",
          severity: "high",
          store_id: "acstore_a",
          product_id: "prod_1",
          link_id: null,
          variant_ids: [],
          markets: [],
          reasons: ["price_list_not_active", "publishable_key_other_channel"],
        },
      ])
      expect(productStoreFindings(clean({ setup_problems: null }))).toEqual([
        expect.objectContaining({
          code: "store_misconfigured",
          reasons: ["setup_unknown"],
        }),
      ])
    })
    it("negative: a store that passes its setup check", () => {
      expect(codes(clean({ setup_problems: [] }))).not.toContain(
        "store_misconfigured"
      )
    })
  })

  describe("store_price_missing (high)", () => {
    it("positive: a variant without a store price for a market", () => {
      expect(
        productStoreFindings(
          clean({ prices: [{ variant_id: "variant_1", market: "nl" }] })
        )
      ).toEqual([
        {
          code: "store_price_missing",
          severity: "high",
          store_id: "acstore_a",
          product_id: "prod_1",
          link_id: null,
          variant_ids: ["variant_2"],
          markets: ["nl"],
          reasons: ["store_price_missing"],
        },
      ])
    })
    it("positive: a price for another market does not count", () => {
      const f = productStoreFindings(
        clean({
          markets: ["de"],
          prices: [
            { variant_id: "variant_1", market: "nl" },
            { variant_id: "variant_2", market: "de" },
          ],
        })
      )
      expect(f).toEqual([
        expect.objectContaining({
          code: "store_price_missing",
          variant_ids: ["variant_1"],
          markets: ["de"],
        }),
      ])
    })
    it("positive: a product without variants cannot be priced", () => {
      expect(productStoreFindings(clean({ variant_ids: [] }))).toEqual([
        expect.objectContaining({
          code: "store_price_missing",
          reasons: ["no_variants"],
        }),
      ])
    })
    it("negative: every variant priced for every market", () => {
      expect(codes(clean())).not.toContain("store_price_missing")
    })
  })

  describe("validation_expired (medium)", () => {
    it("positive: an ineligible run, with its reasons", () => {
      expect(
        productStoreFindings(
          clean({
            links: [
              {
                ...cleanLink(),
                eligible: false,
                reasons: ["price_changed", "catalogue_changed"],
              },
            ],
          })
        )
      ).toEqual([
        {
          code: "validation_expired",
          severity: "medium",
          store_id: "acstore_a",
          product_id: "prod_1",
          link_id: "splink_1",
          variant_ids: [],
          markets: [],
          reasons: ["catalogue_changed", "price_changed"],
        },
      ])
    })
    it("positive: unknown eligibility, no reasons, or no link at all", () => {
      const one = (links: any[]) =>
        productStoreFindings(clean({ links })).map((f) => f.reasons)
      expect(one([{ ...cleanLink(), eligible: null }])).toEqual([
        ["eligibility_unknown"],
      ])
      expect(one([{ ...cleanLink(), eligible: false }])).toEqual([
        ["not_eligible"],
      ])
      expect(one([])).toEqual([["link_missing"]])
    })
    it("negative: an eligible run", () => {
      expect(codes(clean())).not.toContain("validation_expired")
    })
  })

  describe("stock_stale and cost_stale (medium)", () => {
    it("positive: stale or unknown stock and cost", () => {
      expect(
        productStoreFindings(
          clean({
            links: [{ ...cleanLink(), stock: "stale", cost: "unknown" }],
          })
        ).map((f) => [f.code, f.severity, f.link_id, f.reasons])
      ).toEqual([
        ["stock_stale", "medium", "splink_1", ["stock_stale"]],
        ["cost_stale", "medium", "splink_1", ["cost_unknown"]],
      ])
      expect(
        codes(
          clean({
            links: [{ ...cleanLink(), stock: "unknown", cost: "stale" }],
          })
        )
      ).toEqual(["stock_stale", "cost_stale"])
    })
    it("negative: fresh stock and cost", () => {
      expect(codes(clean())).toEqual([])
    })
  })

  it("reports per link when a product has several", () => {
    const f = productStoreFindings(
      clean({
        links: [
          cleanLink("splink_1"),
          { ...cleanLink("splink_2"), stock: "stale" },
        ],
      })
    )
    expect(f.map((x) => [x.code, x.link_id])).toEqual([
      ["stock_stale", "splink_2"],
    ])
  })
})

describe("monitor", () => {
  it("sorts by store, product and code, and drops duplicates", () => {
    const b = clean({ store_id: "acstore_b", prices: [] })
    const a = clean({ setup_problems: null, links: [] })
    const out = monitor([b, a, b])
    expect(out.map((f) => [f.store_id, f.code])).toEqual([
      ["acstore_a", "store_misconfigured"],
      ["acstore_a", "validation_expired"],
      ["acstore_b", "store_price_missing"],
    ])
  })
})

describe("freshnessOf", () => {
  const NOW = "2026-12-11T12:00:00.000Z"
  const minutesAgo = (m: number) =>
    new Date(Date.parse(NOW) - m * 60000).toISOString()
  const variant = (
    over: Partial<FreshnessInputs["supplier_variants"][0]> = {}
  ): FreshnessInputs["supplier_variants"][0] => ({
    stock_state: "in_stock",
    stock_observed_at: minutesAgo(10),
    stock_stale: false,
    cost_status: "valid",
    cost_observed_at: minutesAgo(10),
    ...over,
  })
  const of = (...supplier_variants: FreshnessInputs["supplier_variants"]) =>
    freshnessOf({
      now: NOW,
      supplier: { stock_max_age_minutes: 60, cost_max_age_minutes: 120 },
      supplier_variants,
    })

  it("fresh within the supplier's maximum ages", () => {
    expect(
      of(variant(), variant({ stock_observed_at: minutesAgo(60) }))
    ).toEqual({ stock: "fresh", cost: "fresh" })
  })
  it("stale past the maximum age, or when marked stale", () => {
    expect(
      of(
        variant({
          stock_observed_at: minutesAgo(61),
          cost_observed_at: minutesAgo(121),
        })
      )
    ).toEqual({ stock: "stale", cost: "stale" })
    expect(of(variant({ stock_stale: true, cost_status: "stale" }))).toEqual({
      stock: "stale",
      cost: "stale",
    })
  })
  it("unknown without observations, for unknown states or a future time", () => {
    expect(of()).toEqual({ stock: "unknown", cost: "unknown" })
    expect(of(variant({ stock_state: null, cost_status: "missing" }))).toEqual({
      stock: "unknown",
      cost: "unknown",
    })
    expect(
      of(
        variant({
          stock_observed_at: minutesAgo(-5),
          cost_observed_at: null,
        })
      )
    ).toEqual({ stock: "unknown", cost: "unknown" })
    expect(of(variant({ stock_stale: null, cost_status: "invalid" }))).toEqual({
      stock: "unknown",
      cost: "unknown",
    })
    expect(
      freshnessOf({
        now: "not a time",
        supplier: { stock_max_age_minutes: 60, cost_max_age_minutes: 60 },
        supplier_variants: [variant()],
      })
    ).toEqual({ stock: "unknown", cost: "unknown" })
  })
  it("one stale variant makes the link stale, stale wins over unknown", () => {
    expect(
      of(
        variant(),
        variant({ stock_stale: true }),
        variant({ stock_state: "unknown" })
      ).stock
    ).toBe("stale")
    expect(of(variant(), variant({ stock_state: "unknown" })).stock).toBe(
      "unknown"
    )
  })
})
