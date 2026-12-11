import {
  buildInputs,
  eurPriceBasis,
  quarantineCodes,
  toMinor,
  type RawResearchData,
} from "../inputs"
import { RESEARCH_V1 } from "../rules"
import { GENERATE_CLI_ACTOR_ID } from "../../../scripts/research-generate"
import { SCORE_CLI_ACTOR_ID } from "../../../scripts/research-score"
import { NOW, RECENT } from "./fixtures"

describe("EUR price VAT basis", () => {
  it("uses the currency preference unless an EUR region disagrees", () => {
    expect(eurPriceBasis(true, [])).toBe(true)
    expect(eurPriceBasis(false, [false, null, undefined])).toBe(false)
    expect(eurPriceBasis(true, [true, false])).toBeNull()
    expect(eurPriceBasis(null, [true])).toBeNull()
  })
})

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
        { id: "r1", status: "failed", finished_at: "2026-11-01T00:00:00Z" },
        { id: "r2", status: "cancelled", finished_at: "2026-11-30T00:00:00Z" },
        { id: "r3", status: "succeeded", finished_at: "2026-11-29T00:00:00Z" },
        {
          id: "r4",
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
      cost_history_latest: { id: "scost_1", at: new Date(RECENT) },
      open_cost_alerts: 2,
      open_cost_alert_refs: [
        { id: "spalert_b", at: "2026-11-30T00:00:00Z" },
        { id: "spalert_a", at: null },
      ],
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
    // Source references follow the same runs, newest first, with timestamps.
    expect(i.supplier.run_refs).toEqual([
      { table: "supplier_sync_run", id: "r3", at: "2026-11-29T00:00:00.000Z" },
      { table: "supplier_sync_run", id: "r4", at: "2026-11-28T00:00:00.000Z" },
      { table: "supplier_sync_run", id: "r1", at: "2026-11-01T00:00:00.000Z" },
    ])
    expect(i.cost_history_latest).toEqual({
      table: "supplier_cost_history",
      id: "scost_1",
      at: RECENT,
    })
    expect(i.open_cost_alert_refs).toEqual([
      { table: "supplier_price_alert", id: "spalert_a", at: null },
      {
        table: "supplier_price_alert",
        id: "spalert_b",
        at: "2026-11-30T00:00:00.000Z",
      },
    ])
    const bare = buildInputs(
      {
        ...raw,
        cost_history_latest: undefined,
        open_cost_alert_refs: undefined,
      },
      RESEARCH_V1
    )
    expect(bare.cost_history_latest).toBeNull()
    expect(bare.open_cost_alert_refs).toEqual([])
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

describe("CLI lifecycle actors", () => {
  it("use IDs the lifecycle module accepts ([A-Za-z0-9_-], no ':')", () => {
    // Same pattern as the lifecycle service's actor_id check (service.ts ID).
    const LIFECYCLE_ID = /^[A-Za-z0-9_-]{1,128}$/
    expect(GENERATE_CLI_ACTOR_ID).toMatch(LIFECYCLE_ID)
    expect(SCORE_CLI_ACTOR_ID).toMatch(LIFECYCLE_ID)
  })
})
