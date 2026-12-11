import { designExperiment, recommend, MIN_VERIFIED_ORDERS } from "../optimise"

const base = {
  campaign_id: "c1",
  break_even_cac_minor: 700,
  break_even_roas_bp: 28572,
  verified_orders: 40,
  verified_net_sales_minor: 80_000,
  provider_conversions: 45,
  spend_minor: 20_000,
  spend_final: true,
}

describe("recommendations (proposals only)", () => {
  it("counts only below 30 verified orders or while spend is pending", () => {
    for (const r of [
      recommend({ ...base, verified_orders: MIN_VERIFIED_ORDERS - 1 }),
      recommend({ ...base, spend_final: false }),
      recommend({ ...base, spend_minor: null }),
    ]) {
      expect(r).toMatchObject({
        status: "proposal",
        executes: false,
        approval_required: true,
        causal: false,
        codes: ["insufficient_data"],
      })
      expect(r.evidence.verified_cac_minor).toBeNull()
      expect(r.evidence.verified_roas_bp).toBeNull()
    }
  })

  it("says review when CAC or ROAS is past break-even, never stop or scale", () => {
    const r = recommend({ ...base, spend_minor: 40_000 })
    expect(r.codes).toEqual([
      "review_cac_above_break_even",
      "review_roas_below_break_even",
    ])
    expect(r.evidence).toMatchObject({
      verified_cac_minor: 1000,
      verified_roas_bp: 20000,
    })
    expect(JSON.stringify(r)).not.toMatch(/\b(stop|scale)\b/i)
    expect(recommend({ ...base, break_even_roas_bp: null }).codes).toContain(
      "review_roas_below_break_even"
    )
    expect(recommend({ ...base, spend_minor: 0 }).codes).toEqual([
      "within_break_even",
    ])
  })

  it("is within break-even when both are fine; flags an attribution gap", () => {
    expect(recommend({ ...base, spend_minor: 16_000 }).codes).toEqual([
      "within_break_even",
    ])
    expect(
      recommend({ ...base, spend_minor: 16_000, provider_conversions: 81 })
        .codes
    ).toEqual(["review_attribution_gap"])
    expect(
      recommend({ ...base, verified_orders: 1, provider_conversions: 3 }).codes
    ).toEqual(["insufficient_data", "review_attribution_gap"])
  })
})

describe("experiment designs (proposals only)", () => {
  const input = {
    plan_id: "p1",
    hypothesis_code: "headline_material",
    metric: "verified_paid_orders" as const,
    arms: [
      { creative_id: "a", split_bp: 5000 },
      { creative_id: "b", split_bp: 5000 },
    ],
    max_days: 14,
    break_even_cac_minor: 700,
  }
  it("designs a bounded test that does not execute", () => {
    expect(designExperiment(input)).toMatchObject({
      status: "proposal",
      executes: false,
      approval_required: true,
      min_orders_per_arm: 30,
      break_even_budget_minor: 700 * 30 * 2,
      causal_claim_allowed: false,
    })
  })
  it.each([
    [{ arms: [{ creative_id: "a", split_bp: 10000 }] }, "invalid_arms"],
    [
      {
        arms: [
          { creative_id: "a", split_bp: 5000 },
          { creative_id: "a", split_bp: 5000 },
        ],
      },
      "duplicate",
    ],
    [
      {
        arms: [
          { creative_id: "a", split_bp: 9500 },
          { creative_id: "b", split_bp: 500 },
        ],
      },
      "invalid_split",
    ],
    [
      {
        arms: [
          { creative_id: "a", split_bp: 5000 },
          { creative_id: "b", split_bp: 4000 },
        ],
      },
      "invalid_split",
    ],
    [{ max_days: 3 }, "invalid_max_days"],
    [{ max_days: 91 }, "invalid_max_days"],
    [{ min_orders_per_arm: 10 }, "invalid_min_orders"],
    [{ break_even_cac_minor: -1 }, "invalid_break_even_cac"],
  ])("refuses %#", (over, message) => {
    expect(() => designExperiment({ ...input, ...(over as object) })).toThrow(
      message
    )
  })
  it("refuses missing arms", () => {
    expect(() =>
      designExperiment({ ...input, arms: undefined as never })
    ).toThrow("invalid_arms")
  })
})
