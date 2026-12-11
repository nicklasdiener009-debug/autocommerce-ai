import fc from "fast-check"
import { breakEvenRoasBp } from "../../pricing/profitability"
import { evaluatePlan, type ValidationFacts } from "../plan"

const facts = (over: Partial<ValidationFacts> = {}): ValidationFacts => ({
  run_id: "vrun_1",
  link_id: "link_1",
  product_id: "prod_1",
  store_id: "sc_a",
  effective_status: "passed_with_warnings",
  finished_at: "2026-12-10T00:00:00.000Z",
  margin_pairs: [
    {
      variant_id: "var_b",
      market: "nl",
      status: "passed_with_warnings",
      calculation: {
        net_price: "2479",
        contribution: "900",
        margin_bp: "3630",
      },
    },
    {
      variant_id: "var_a",
      market: "nl",
      status: "passed",
      calculation: {
        net_price: "2000",
        contribution: "700",
        margin_bp: "3500",
      },
    },
    {
      variant_id: "var_a",
      market: "de",
      status: "passed",
      calculation: {
        net_price: "2100",
        contribution: "800",
        margin_bp: "3809",
      },
    },
  ],
  ...over,
})
const req = { store_id: "sc_a", market: "nl" as const }

describe("evaluatePlan", () => {
  it("uses the worst variant and the PROMPT-012 break-even formulas", () => {
    const r = evaluatePlan(facts(), req)
    expect(r).toEqual({
      eligible: true,
      economics: expect.objectContaining({
        variant_id: "var_a",
        currency: "eur",
        net_price_minor: 2000,
        contribution_before_advertising_minor: 700,
        break_even_cac_minor: 700,
        break_even_roas_bp: breakEvenRoasBp(2000, 700),
        label: "estimated",
        validation_run_id: "vrun_1",
        data_observed_at: "2026-12-10T00:00:00.000Z",
        target_cac_minor: null,
      }),
    })
  })

  it("narrows to one variant and accepts a target at or below break-even", () => {
    const r = evaluatePlan(facts(), {
      ...req,
      variant_id: "var_b",
      target_cac_minor: 900,
    })
    expect(r.eligible && r.economics.break_even_cac_minor).toBe(900)
    expect(
      evaluatePlan(facts(), {
        ...req,
        variant_id: "var_b",
        target_cac_minor: 901,
      })
    ).toEqual({
      eligible: false,
      reasons: ["target_cac_above_break_even"],
    })
  })

  it.each([
    [null, "validation_missing"],
    [facts({ store_id: null }), "validation_other_store"],
    [facts({ store_id: "sc_b" }), "validation_other_store"],
    [facts({ effective_status: "expired" }), "validation_expired"],
    [facts({ effective_status: "failed" }), "validation_not_passed"],
    [
      facts({ effective_status: "requires_owner_approval" }),
      "validation_not_passed",
    ],
    [facts({ margin_pairs: [] }), "profitability_estimate_missing"],
  ])("refuses %#: %s", (f, reason) => {
    expect(evaluatePlan(f, req)).toEqual({ eligible: false, reasons: [reason] })
  })

  it("ignores pairs without a usable estimate", () => {
    const f = facts({
      margin_pairs: [
        {
          variant_id: "v1",
          market: "nl",
          status: "blocked",
          calculation: null,
        },
        {
          variant_id: "v2",
          market: "nl",
          status: "failed",
          calculation: {
            net_price: "100",
            contribution: "50",
            margin_bp: "5000",
          },
        },
        { variant_id: "v3", market: "nl", status: "passed", calculation: null },
        {
          variant_id: "v4",
          market: "nl",
          status: "passed",
          calculation: { net_price: "1.5", contribution: "1", margin_bp: "1" },
        },
        {
          variant_id: "v5",
          market: "nl",
          status: "passed",
          calculation: { net_price: "0", contribution: "0", margin_bp: "0" },
        },
        {
          variant_id: "v6",
          market: "nl",
          status: "passed",
          calculation: {
            net_price: "99999999999999999",
            contribution: "1",
            margin_bp: "1",
          },
        },
      ],
    })
    expect(evaluatePlan(f, req)).toEqual({
      eligible: false,
      reasons: ["profitability_estimate_missing"],
    })
  })

  it("refuses a product that loses money before advertising", () => {
    const f = facts({
      margin_pairs: [
        {
          variant_id: "v",
          market: "nl",
          status: "passed_with_warnings",
          calculation: { net_price: "1000", contribution: "0", margin_bp: "0" },
        },
      ],
    })
    expect(evaluatePlan(f, req)).toEqual({
      eligible: false,
      reasons: ["not_profitable"],
    })
  })

  it("refuses an invalid target", () => {
    expect(evaluatePlan(facts(), { ...req, target_cac_minor: -1 })).toEqual({
      eligible: false,
      reasons: ["invalid_target"],
    })
    expect(evaluatePlan(facts(), { ...req, target_cac_minor: 1.5 })).toEqual({
      eligible: false,
      reasons: ["invalid_target"],
    })
  })

  it("breaks ties between equal contributions by variant id", () => {
    const calc = { net_price: "1000", contribution: "100", margin_bp: "1000" }
    const f = facts({
      margin_pairs: [
        { variant_id: "z", market: "nl", status: "passed", calculation: calc },
        { variant_id: "a", market: "nl", status: "passed", calculation: calc },
        { variant_id: "m", market: "nl", status: "passed", calculation: calc },
      ],
    })
    const r = evaluatePlan(f, req)
    expect(r.eligible && r.economics.variant_id).toBe("a")
  })

  it("property: spending the break-even CAC per order never exceeds the contribution", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 1, max: 10_000_000 }),
        (net, c) => {
          const contribution = Math.min(c, net)
          const f = facts({
            margin_pairs: [
              {
                variant_id: "v",
                market: "nl",
                status: "passed",
                calculation: {
                  net_price: String(net),
                  contribution: String(contribution),
                  margin_bp: "0",
                },
              },
            ],
          })
          const r = evaluatePlan(f, req)
          if (!r.eligible) return false
          const e = r.economics
          // ROAS at break-even times spend covers net sales: net*10000 <= roas*contribution.
          return (
            e.break_even_cac_minor <= contribution &&
            Number.isSafeInteger(e.break_even_cac_minor) &&
            e.break_even_roas_bp !== null &&
            e.break_even_roas_bp * contribution >= net * 10000
          )
        }
      )
    )
  })
})
