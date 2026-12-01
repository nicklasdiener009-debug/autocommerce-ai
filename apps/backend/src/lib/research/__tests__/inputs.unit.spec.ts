import {
  buildInputs,
  quarantineCodes,
  toMinor,
  type RawResearchData,
} from "../inputs"
import { RESEARCH_V1 } from "../rules"
import { NOW, RECENT } from "./fixtures"

describe("research inputs from stored rows", () => {
  it("converts Medusa major-unit amounts to integer cents without rounding", () => {
    expect(toMinor(10)).toBe("1000")
    expect(toMinor("24.95")).toBe("2495")
    expect(toMinor("24.9")).toBe("2490")
    expect(toMinor("24.950")).toBe("2495")
    expect(toMinor({ value: "3.5" })).toBe("350")
    expect(toMinor("24.955")).toBeNull()
    expect(toMinor(-1)).toBeNull()
    expect(toMinor("1e3")).toBeNull()
    expect(toMinor(null)).toBeNull()
    expect(toMinor(undefined)).toBeNull()
  })

  it("reads quarantine codes", () => {
    expect(quarantineCodes(null)).toBeNull()
    expect(quarantineCodes([])).toBeNull()
    expect(quarantineCodes({})).toBeNull()
    expect(quarantineCodes(["a", { code: "b" }, 3])).toEqual([
      "a",
      "b",
      "quarantined",
    ])
    expect(quarantineCodes({ codes: ["x"] })).toEqual(["quarantined"])
  })

  it("keeps finished runs newest first, drops unknown values, filters assumption keys", () => {
    const raw: RawResearchData = {
      candidate: {
        id: "rcand_1",
        link_id: "splink_1",
        supplier_id: "acme",
        product_id: "prod_1",
      },
      link: {
        id: "splink_1",
        supplier_id: "acme",
        product_id: "prod_1",
        quarantine: null,
      },
      quality: {
        score: 70,
        rules_version: "q",
        components: [{ rule: "x", weight: 1, result: "pass" }],
        computed_at: new Date(RECENT),
      },
      supplier: { status: "active", mapping: { stock_max_age_minutes: 60 } },
      runs: [
        { status: "failed", finished_at: "2026-11-01T00:00:00Z" },
        { status: "cancelled", finished_at: "2026-11-30T00:00:00Z" },
        { status: "succeeded", finished_at: "2026-11-29T00:00:00Z" },
        {
          status: "partial",
          finished_at: null,
          started_at: "2026-11-28T00:00:00Z",
        },
        { status: "running" },
      ],
      offers: [
        {
          external_variant_id: "V1",
          stock_state: "weird",
          cost_currency: "EUR",
          cost_amount_minor: "500",
          cost_status: "odd",
          cost_observed_at: "not a date",
        },
        { external_variant_id: "V2" },
      ],
      cost_history_rows: 1,
      open_cost_alerts: 0,
      prices: [
        { variant_id: "variant_1", currency_code: "eur", amount: 12.5 },
        { variant_id: "variant_1", currency_code: "eur", amount: "1.234" },
      ],
      price_includes_vat: null,
      assumptions: [
        {
          id: "a1",
          key: "cost_vat_basis",
          value: "net",
          entered_by: "u",
          entered_at: new Date(NOW),
        },
        {
          id: "a2",
          key: "demand",
          value: "high",
          entered_by: "u",
          entered_at: NOW,
        },
      ],
      duplicate: null,
      now: new Date(NOW),
    }
    const i = buildInputs(raw, RESEARCH_V1)
    expect(i.supplier.runs).toEqual(["succeeded", "partial", "failed"])
    expect(i.supplier.stock_max_age_minutes).toBe(60)
    expect(i.supplier.cost_max_age_minutes).toBe(10080)
    expect(i.offers[0]).toMatchObject({
      stock_state: null,
      cost_status: null,
      cost_observed_at: null,
      cost: { currency: "EUR", amount_minor: "500" },
    })
    expect(i.offers[1]).toMatchObject({
      cost: null,
      variant_id: null,
      stock_stale: null,
    })
    expect(i.prices).toEqual([
      { variant_id: "variant_1", currency: "EUR", amount_minor: "1250" },
    ])
    expect(i.assumptions.map((a) => a.id)).toEqual(["a1"])
    expect(i.quality).toMatchObject({
      id: null,
      score: 70,
      computed_at: RECENT,
    })
    expect(
      buildInputs({ ...raw, quality: null }, RESEARCH_V1).quality
    ).toBeNull()
    expect(
      buildInputs(
        { ...raw, quality: { ...raw.quality!, components: "x" } },
        RESEARCH_V1
      ).quality!.components
    ).toBeNull()
  })
})
