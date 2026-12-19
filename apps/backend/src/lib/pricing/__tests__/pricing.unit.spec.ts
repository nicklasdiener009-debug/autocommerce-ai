import {
  COST_MODEL_VERSION,
  D030_MIN_CONTRIBUTION_MARGIN_BP,
  MAX_SEARCH_STEPS,
  breakEvenCac,
  breakEvenRoasBp,
  cac,
  cogs,
  contribution,
  contributionAfterAllowances,
  contributionMarginBp,
  evaluateCostModel,
  grossMarginBp,
  grossProfit,
  grossSales,
  lineGross,
  markupBp,
  marginLowerBound,
  marginUpperBound,
  netSales,
  parseCostModel,
  parsePricingRuleSet,
  productProfitability,
  recommendPrice,
  roasBp,
  selectRuleSet,
  storeProfitability,
  type ProductOrderLine,
  type ProductProfitabilityInput,
} from ".."
import { div, mulMinor, ratioBp, subMinor } from "../int"
import { costModel, evidence, rules } from "./fixtures"

describe("integer helpers", () => {
  it("multiplies, divides and subtracts exactly through money.ts", () => {
    expect(mulMinor(123456789, 1000)).toBe(123456789000)
    expect(mulMinor(-7, 3)).toBe(-21)
    expect(() => mulMinor(Number.MAX_SAFE_INTEGER, 2)).toThrow("invalid_money")
    expect(div(7, 2, "half_up")).toBe(4)
    expect(div(-7, 2, "half_up")).toBe(-4)
    expect(div(7, 2, "trunc")).toBe(3)
    expect(div(-7, 2, "floor")).toBe(-4)
    expect(div(-7, 2, "ceil")).toBe(-3)
    expect(ratioBp(1, 3, "trunc")).toBe(3333)
    expect(ratioBp(1, 3, "ceil")).toBe(3334)
    expect(subMinor(5, 8)).toBe(-3)
  })
})

describe("cost model cost-v1", () => {
  it("parses a valid model and reports issues for invalid ones", () => {
    expect(parseCostModel(costModel())).toEqual({
      ok: true,
      model: costModel(),
    })
    const bad = costModel()
    bad.components.supplier_cost = {
      amount_minor: null,
      currency: "eur",
      class: "known",
      source_ref: null,
    }
    const r = parseCostModel(bad)
    expect(r.ok).toBe(false)
    expect((r as { issues: string[] }).issues.join()).toContain(
      "components.supplier_cost"
    )
    const bad2 = costModel()
    bad2.components.packaging = {
      amount_minor: 5,
      currency: "eur",
      class: "missing",
      source_ref: null,
    }
    expect(parseCostModel(bad2).ok).toBe(false)
    expect(
      parseCostModel({
        ...costModel(),
        components: {
          ...costModel().components,
          packaging: { ...costModel().components.packaging, amount_minor: -1 },
        },
      }).ok
    ).toBe(false)
    expect(parseCostModel({ ...costModel(), version: "cost-v2" }).ok).toBe(
      false
    )
  })
  it("sums a complete model and labels it actual when every component is known", () => {
    expect(evaluateCostModel(costModel())).toEqual({
      version: COST_MODEL_VERSION,
      currency: "eur",
      status: "complete",
      total_minor: 2600,
      partial_total_minor: 2600,
      missing: [],
      currency_mismatch: [],
      not_included: [],
      label: "actual",
    })
  })
  it("labels estimated, allocated or historical components as estimated", () => {
    for (const cls of ["estimated", "allocated", "historical"] as const) {
      expect(evaluateCostModel(costModel({}, { packaging: cls })).label).toBe(
        "estimated"
      )
    }
  })
  it("never turns a missing mandatory component into 0", () => {
    const e = evaluateCostModel(costModel({ supplier_cost: null }))
    expect(e).toMatchObject({
      status: "incomplete",
      total_minor: null,
      missing: ["supplier_cost"],
      label: "incomplete",
      partial_total_minor: 600,
    })
  })
  it("lists missing optional components as not included", () => {
    const e = evaluateCostModel(costModel({ return_allowance: null }))
    expect(e).toMatchObject({
      status: "complete",
      total_minor: 2600,
      not_included: ["return_allowance"],
      // A missing optional component caps the label at estimated.
      label: "estimated",
    })
  })
  it("refuses to add amounts in another currency", () => {
    const m = costModel()
    m.components.supplier_shipping = {
      ...m.components.supplier_shipping,
      currency: "gbp",
    }
    expect(evaluateCostModel(m)).toMatchObject({
      status: "incomplete",
      total_minor: null,
      currency_mismatch: ["supplier_shipping"],
    })
  })
})

describe("profitability formulas", () => {
  const lines = [
    { unit_price_minor: 2420, quantity: 2, discount_minor: 0, vat_bp: 2100 },
    { unit_price_minor: 1190, quantity: 1, discount_minor: 190, vat_bp: 1900 },
  ]
  it("computes gross and net sales with documented rounding", () => {
    expect(grossSales(lines)).toBe(5840)
    // 4840 / 1.21 = 4000; 1000 / 1.19 = 840.33 -> 840; minus refunds 100.
    expect(netSales(lines, 0)).toBe(4840)
    expect(netSales(lines, 100)).toBe(4740)
    expect(grossSales([])).toBe(0)
    expect(lineGross(lines[1])).toBe(1000)
  })
  it("keeps a safe discounted gross exact with either large factor", () => {
    const quantity = 3_002_399_751_580_330 // three times this is MAX_SAFE_INTEGER - 1
    const bulk = {
      ...lines[0],
      unit_price_minor: 3,
      quantity,
      discount_minor: 999,
    }
    const swapped = { ...bulk, unit_price_minor: quantity, quantity: 3 }
    expect(lineGross(swapped)).toBe(Number.MAX_SAFE_INTEGER - 1000)
    expect(lineGross(bulk)).toBe(lineGross(swapped))
    expect(grossSales([bulk, lines[1]])).toBe(Number.MAX_SAFE_INTEGER)
  })
  it("accepts zero-cost units up to the largest valid quantity", () => {
    const free = {
      ...lines[0],
      unit_price_minor: 0,
      quantity: Number.MAX_SAFE_INTEGER,
    }
    expect(lineGross(free)).toBe(0)
    expect(grossSales([free, lines[1]])).toBe(1000)
  })
  it("rejects unsafe quantities, products and sales totals", () => {
    const max = {
      ...lines[0],
      unit_price_minor: Number.MAX_SAFE_INTEGER,
      quantity: 1,
    }
    expect(() =>
      lineGross({
        ...max,
        unit_price_minor: 0,
        quantity: Number.MAX_SAFE_INTEGER + 1,
      })
    ).toThrow("invalid_quantity")
    expect(() => lineGross({ ...max, quantity: 2 })).toThrow("invalid_money")
    expect(() => grossSales([max, lines[1]])).toThrow("invalid_money")
  })
  it("rejects invalid lines and refunds", () => {
    expect(() => grossSales([{ ...lines[0], quantity: -1 }])).toThrow(
      "invalid_quantity"
    )
    expect(() => grossSales([{ ...lines[0], quantity: 1.5 }])).toThrow(
      "invalid_quantity"
    )
    expect(() => grossSales([{ ...lines[0], vat_bp: -1 }])).toThrow(
      "invalid_vat_bp"
    )
    expect(() => grossSales([{ ...lines[0], unit_price_minor: -1 }])).toThrow(
      "invalid_money"
    )
    expect(() =>
      grossSales([{ ...lines[0], quantity: 1, discount_minor: 2421 }])
    ).toThrow("discount exceeds")
    expect(() => grossSales([{ ...lines[0], discount_minor: 0.5 }])).toThrow(
      "invalid_money"
    )
    expect(() => netSales(lines, -1)).toThrow("invalid_money")
  })
  it("keeps margin and markup apart", () => {
    // Net price 10000, cost 6000: margin 40 %, markup 66.66 %.
    expect(grossMarginBp(grossProfit(10000, 6000), 10000)).toBe(4000)
    expect(markupBp(10000, 6000)).toBe(6666)
    expect(markupBp(10000, 0)).toBeNull()
    expect(grossMarginBp(100, 0)).toBeNull()
    expect(grossMarginBp(-500, 10000)).toBe(-500)
  })
  it("computes the contribution margin with its null case", () => {
    expect(contributionMarginBp(2500, 10000)).toBe(2500)
    expect(contributionMarginBp(2500, 0)).toBeNull()
  })
  it("computes acquisition metrics with their null cases", () => {
    expect(cac(1000, 3)).toBe(333)
    expect(cac(1001, 2)).toBe(501)
    expect(cac(1000, 0)).toBeNull()
    expect(roasBp(5000, 1000)).toBe(50000)
    expect(roasBp(5000, 0)).toBeNull()
    expect(breakEvenCac(1000, 3)).toBe(333)
    expect(breakEvenCac(-1000, 3)).toBe(-334)
    expect(breakEvenCac(1000, 0)).toBeNull()
    expect(breakEvenRoasBp(10000, 3000)).toBe(33334)
    expect(breakEvenRoasBp(10000, 0)).toBeNull()
    expect(breakEvenRoasBp(10000, -5)).toBeNull()
  })
  it("computes cogs from the landed cost components", () => {
    const m = costModel({ fx_cost: 30, packaging: 20, return_allowance: 999 })
    expect(cogs([{ cost: m, quantity: 3 }])).toEqual({
      amount_minor: 3 * 2550,
      label: "actual",
      reasons: [],
    })
    expect(
      cogs([{ cost: costModel({}, { packaging: "estimated" }), quantity: 1 }])
        .label
    ).toBe("estimated")
    expect(
      cogs([{ cost: costModel({ supplier_shipping: null }), quantity: 1 }])
    ).toEqual({
      amount_minor: null,
      label: "incomplete",
      reasons: ["supplier_shipping_missing:variant_test_1"],
    })
    const mm = costModel()
    mm.components.fx_cost = { ...mm.components.fx_cost, currency: "gbp" }
    expect(cogs([{ cost: mm, quantity: 1 }]).reasons).toEqual([
      "fx_cost_currency_mismatch:variant_test_1",
    ])
    expect(() => cogs([{ cost: m, quantity: -1 }])).toThrow("invalid_quantity")
    expect(cogs([])).toEqual({ amount_minor: 0, label: "actual", reasons: [] })
  })
})

describe("product and store profitability (order-contribution-v1 base)", () => {
  const line = (patch: Partial<ProductOrderLine> = {}): ProductOrderLine => ({
    line: {
      order_id: "order_test_1",
      line_id: "line_test_1",
      product_id: "prod_test_1",
      variant_id: "variant_test_1",
      store_id: "acstore_test",
      market: "nl",
      captured_at: "2026-10-01T10:00:00Z",
      quantity: 2,
      total: "9680",
      currency: "eur",
      vat_bp: "2100",
    },
    costs: {
      unit_cost: "2000",
      unit_cost_reason: null,
      unit_cost_label: "actual",
      unit_shipping: "500",
      unit_shipping_label: "actual",
      fee_bp: "290",
      fee_fixed: "25",
      fee_label: "actual",
    },
    fee_share: "300",
    refunds: { status: "checked", amount_excl_vat: "0" },
    settled: true,
    extras: costModel({ return_allowance: 50, other: 10 }),
    ...patch,
  })
  const input = (
    patch: Partial<ProductProfitabilityInput> = {}
  ): ProductProfitabilityInput => ({
    product_id: "prod_test_1",
    currency: "eur",
    lines: [line()],
    advertising_minor: 1000,
    new_customers: 2,
    ...patch,
  })

  it("sums order-contribution-v1 line results and keeps extras apart", () => {
    expect(contribution([])).toBe(0)
    expect(contribution([{ contribution: "5" }, { contribution: "-2" }])).toBe(
      3
    )
    expect(
      contribution([{ contribution: "5" }, { contribution: null }])
    ).toBeNull()
    expect(contributionAfterAllowances(2700, 120, 1000)).toBe(1580)
  })

  it("computes every metric for a complete product", () => {
    const p = productProfitability(input())
    // net 8000; order-contribution-v1: 8000 - 4000 - 1000 - fee 300 = 2700.
    // allowances 2 * (50 + 10) = 120; after allowances and ads 1580.
    expect(p).toMatchObject({
      formula: "profitability-v1",
      contribution_formula: "order-contribution-v1",
      gross_sales_minor: 9680,
      net_sales_minor: 8000,
      cogs_minor: 5000,
      gross_profit_minor: 3000,
      gross_margin_bp: 3750,
      markup_bp: 6000,
      contribution_minor: 2700,
      contribution_margin_bp: 3375,
      allowances_minor: 120,
      contribution_after_allowances_minor: 1580,
      contribution_after_allowances_margin_bp: 1975,
      roas_bp: 80000,
      cac_minor: 500,
      break_even_cac_minor: 1290,
      break_even_roas_bp: 31008,
      label: "actual",
      reasons: [],
      not_included: [],
    })
    expect(p.lines[0].contribution).toBe("2700")
    // fx_cost and packaging are landed cost (cogs) and extras.
    const fx = productProfitability(
      input({
        lines: [line({ extras: costModel({ fx_cost: 30, packaging: 20 }) })],
      })
    )
    expect(fx).toMatchObject({
      cogs_minor: 5100,
      allowances_minor: 100,
      contribution_minor: 2700,
    })
  })

  it("follows order-contribution-v1 rules: refunds, customer-paid shipping, order-date cost", () => {
    const refunded = productProfitability(
      input({
        lines: [
          line({ refunds: { status: "checked", amount_excl_vat: "400" } }),
        ],
      })
    )
    expect(refunded).toMatchObject({
      net_sales_minor: 7600,
      contribution_minor: 2300,
    })
    const unknown = productProfitability(
      input({ lines: [line({ refunds: { status: "unknown" } })] })
    )
    expect(unknown).toMatchObject({
      net_sales_minor: null,
      contribution_minor: null,
      label: "incomplete",
    })
    expect(unknown.reasons).toContain("refunds_not_checked")
    const paid = productProfitability(
      input({ lines: [line({ customer_paid_shipping: true })] })
    )
    expect(paid.reasons).toContain("customer_paid_shipping")
    expect(paid.contribution_minor).toBeNull()
    const noCost = productProfitability(
      input({
        lines: [
          line({
            costs: {
              ...line().costs,
              unit_cost: null,
              unit_cost_reason: "supplier_cost_missing",
            },
          }),
        ],
      })
    )
    expect(noCost).toMatchObject({
      cogs_minor: null,
      gross_profit_minor: null,
      markup_bp: null,
    })
    expect(noCost.reasons).toContain("supplier_cost_missing")
    const noFee = productProfitability(
      input({ lines: [line({ fee_share: null })] })
    )
    expect(noFee.reasons).toContain("payment_fee_missing")
  })

  it("is incomplete, with null metrics, when anything is missing or mismatched", () => {
    const p = productProfitability(
      input({ advertising_minor: null, new_customers: null })
    )
    expect(p).toMatchObject({
      contribution_minor: null,
      contribution_after_allowances_minor: null,
      roas_bp: null,
      cac_minor: null,
      break_even_cac_minor: null,
      break_even_roas_bp: null,
      label: "incomplete",
      reasons: ["advertising_unknown"],
    })
    expect(productProfitability(input({ currency: "gbp" })).reasons).toContain(
      "currency_not_eur"
    )
    expect(
      productProfitability(
        input({
          lines: [
            line({
              extras: costModel({}, {}, { variant_id: "variant_other" }),
            }),
          ],
        })
      ).reasons
    ).toContain("cost_model_mismatch:line_test_1")
    expect(
      productProfitability(
        input({
          lines: [line({ line: { ...line().line, product_id: "prod_other" } })],
        })
      ).reasons
    ).toContain("line_other_product:line_test_1")
    const mm = costModel()
    mm.components.return_allowance = {
      ...mm.components.return_allowance,
      currency: "gbp",
    }
    expect(
      productProfitability(input({ lines: [line({ extras: mm })] })).reasons
    ).toContain("return_allowance_currency_mismatch:line_test_1")
    const bad = productProfitability(
      input({ lines: [line({ line: { ...line().line, quantity: 0 } })] })
    )
    expect(bad).toMatchObject({
      net_sales_minor: null,
      cogs_minor: null,
      label: "incomplete",
    })
    expect(bad.reasons).toContain("invalid_line")
    const noVat = productProfitability(
      input({ lines: [line({ line: { ...line().line, vat_bp: null } })] })
    )
    expect(noVat.net_sales_minor).toBeNull()
  })

  it("never throws on an amount beyond the safe-integer range", () => {
    const huge = productProfitability(
      input({
        lines: [line({ line: { ...line().line, total: "9007199254740993" } })],
      })
    )
    expect(huge).toMatchObject({
      gross_sales_minor: null,
      net_sales_minor: null,
      contribution_minor: null,
      allowances_minor: null,
      label: "incomplete",
      reasons: ["amount_out_of_range"],
    })
    expect(huge.lines).toHaveLength(1)
    expect(storeProfitability("acstore_test", "eur", [huge]).reasons).toEqual([
      "incomplete:prod_test_1",
    ])
    // Other errors are not swallowed.
    expect(() =>
      productProfitability({
        ...input(),
        lines: [{ ...line(), extras: undefined as never }],
      })
    ).toThrow()
  })
  it("labels pending, estimated and not-included cases", () => {
    expect(
      productProfitability(input({ lines: [line({ settled: false })] })).label
    ).toBe("pending")
    expect(
      productProfitability(
        input({
          lines: [line({ extras: costModel({}, { packaging: "allocated" }) })],
        })
      ).label
    ).toBe("estimated")
    expect(
      productProfitability(
        input({
          lines: [
            line({
              costs: { ...line().costs, unit_shipping_label: "estimated" },
            }),
          ],
        })
      ).label
    ).toBe("estimated")
    const missing = productProfitability(
      input({
        lines: [line({ extras: costModel({ refund_allowance: null }) })],
      })
    )
    expect(missing).toMatchObject({
      label: "estimated",
      not_included: ["refund_allowance"],
    })
  })

  it("sums stores and keeps the complete-only sum apart from the total", () => {
    const a = productProfitability(input())
    const b = productProfitability(
      input({
        product_id: "prod_test_2",
        lines: [line({ line: { ...line().line, product_id: "prod_test_2" } })],
      })
    )
    const est = productProfitability(
      input({
        lines: [line({ extras: costModel({}, { packaging: "estimated" }) })],
      })
    )
    const pend = productProfitability(
      input({ lines: [line({ settled: false })] })
    )
    const inc = productProfitability(
      input({ product_id: "prod_test_3", advertising_minor: null })
    )
    expect(storeProfitability("acstore_test", "eur", [a, b])).toMatchObject({
      products_total: 2,
      products_complete: 2,
      net_sales_minor: 16000,
      contribution_minor: 5400,
      contribution_margin_bp: 3375,
      contribution_after_allowances_minor: 3160,
      label: "actual",
    })
    expect(storeProfitability("acstore_test", "eur", [a, est]).label).toBe(
      "estimated"
    )
    expect(storeProfitability("acstore_test", "eur", [est, pend]).label).toBe(
      "pending"
    )
    const s = storeProfitability("acstore_test", "eur", [a, inc])
    expect(s).toMatchObject({
      net_sales_minor: null,
      contribution_minor: null,
      contribution_margin_bp: null,
      contribution_after_allowances_minor: null,
      products_complete: 1,
      label: "incomplete",
      complete_only: {
        net_sales_minor: 8000,
        contribution_minor: 2700,
        contribution_after_allowances_minor: 1580,
      },
    })
    expect(s.reasons).toEqual(["incomplete:prod_test_3"])
    expect(storeProfitability("acstore_test", "gbp", [a]).reasons).toEqual([
      "currency_mismatch:prod_test_1",
    ])
    expect(storeProfitability("acstore_test", "eur", [])).toMatchObject({
      net_sales_minor: 0,
      contribution_margin_bp: null,
      label: "actual",
    })
  })
})

describe("pricing rule sets", () => {
  it("applies the D-030 default and refuses a looser minimum", () => {
    const { min_contribution_margin_bp: _, ...noMargin } = rules()
    expect(parsePricingRuleSet(noMargin)).toMatchObject({
      ok: true,
      rules: { min_contribution_margin_bp: D030_MIN_CONTRIBUTION_MARGIN_BP },
    })
    expect(
      parsePricingRuleSet(rules({ min_contribution_margin_bp: 1999 })).ok
    ).toBe(false)
    expect(
      parsePricingRuleSet(rules({ min_contribution_margin_bp: 10000 })).ok
    ).toBe(false)
    expect(
      parsePricingRuleSet(rules({ min_price_minor: 500, max_price_minor: 400 }))
    ).toEqual({
      ok: false,
      issues: ["rules: min_price_minor must not exceed max_price_minor"],
    })
    expect(
      parsePricingRuleSet(rules({ min_price_minor: 400, max_price_minor: 500 }))
        .ok
    ).toBe(true)
    expect(parsePricingRuleSet({ ...rules(), rounding: "ends_49" }).ok).toBe(
      false
    )
    expect(parsePricingRuleSet({ ...rules(), max_change_bp: 0 }).ok).toBe(false)
  })
  it("requires a currency for price limits", () => {
    const { currency: _c, ...noCurrency } = rules({ max_price_minor: 5000 })
    expect(parsePricingRuleSet(noCurrency)).toEqual({
      ok: false,
      issues: ["rules: currency is required when a price limit is set"],
    })
    const { currency: _d, ...plain } = rules()
    expect(parsePricingRuleSet(plain).ok).toBe(true)
    expect(parsePricingRuleSet({ ...rules(), currency: "usd" }).ok).toBe(false)
  })
  it("selects the most specific rule set and refuses ambiguity", () => {
    const g = rules({ version: "global" })
    const mk = rules({ version: "market", market: "nl" })
    const st = rules({ version: "store", store_id: "acstore_test" })
    const both = rules({
      version: "both",
      store_id: "acstore_test",
      market: "nl",
    })
    const other = rules({
      version: "other",
      store_id: "acstore_other",
      market: "nl",
    })
    expect(
      selectRuleSet([g, mk, st, both, other], "acstore_test", "nl")
    ).toEqual({ rules: both })
    expect(selectRuleSet([g, mk, st, other], "acstore_test", "nl")).toEqual({
      rules: st,
    })
    expect(selectRuleSet([g, mk, other], "acstore_test", "nl")).toEqual({
      rules: mk,
    })
    expect(selectRuleSet([g, mk], "acstore_test", "de")).toEqual({ rules: g })
    expect(selectRuleSet([other], "acstore_test", "nl")).toEqual({
      error: "rule_set_missing",
    })
    expect(
      selectRuleSet([g, rules({ version: "g2" })], "acstore_test", "nl")
    ).toEqual({ error: "rule_set_ambiguous" })
  })
})

describe("recommendPrice", () => {
  it("raises a price below the minimum margin to the lowest compliant rounded price", () => {
    const r = recommendPrice(costModel(), 2999, rules(), evidence())
    expect(r).toMatchObject({
      formula: "recommend-v1",
      rule_set_version: "rules-test-1",
      currency: "eur",
      current_minor: 2999,
      proposed_minor: 3995,
      change_bp: 3321,
      current_margin_bp: -536,
      estimated_margin_bp: 2001,
      required_price_minor: null,
      confidence: "medium",
      risk: "high",
      labels: ["TEST CONFIGURATION"],
      approval_required: true,
    })
    expect(r.reason_codes).toEqual([
      "competitor_unavailable",
      "demand_unavailable",
      "raise_to_min_margin",
      "rounded_ends_95",
    ])
    expect(r.cost_breakdown).toEqual({
      at_price_minor: 3995,
      vat_bp: 2100,
      net_price_minor: 3302,
      supplier_shipping_minor: 500,
      other_costs_minor: 2000,
      payment_fee_minor: 141,
      contribution_minor: 661,
      contribution_margin_bp: 2001,
      not_included: [],
    })
    // One grid step lower would break the minimum margin.
    expect(
      recommendPrice(costModel(), 3895, rules(), evidence()).proposed_minor
    ).toBe(3995)
  })
  it("proposes nothing when the current price already complies", () => {
    const r = recommendPrice(costModel(), 5000, rules(), evidence())
    expect(r).toMatchObject({
      proposed_minor: null,
      change_bp: null,
      estimated_margin_bp: 3538,
      risk: "low",
      approval_required: true,
    })
    expect(r.reason_codes).toContain("current_price_compliant")
  })
  it("supports each rounding mode", () => {
    expect(
      recommendPrice(
        costModel(),
        2999,
        rules({ rounding: "ends_99" }),
        evidence()
      ).proposed_minor
    ).toBe(3999)
    expect(
      recommendPrice(
        costModel(),
        2999,
        rules({ rounding: "whole" }),
        evidence()
      ).proposed_minor
    ).toBe(4000)
    expect(
      recommendPrice(costModel(), 2999, rules({ rounding: "none" }), evidence())
        .proposed_minor
    ).toBe(3995)
    const jpy = costModel(
      { supplier_cost: 2000, supplier_shipping: 500 },
      {},
      { currency: "jpy" }
    )
    for (const k of Object.keys(
      jpy.components
    ) as (keyof typeof jpy.components)[])
      jpy.components[k].currency = "jpy"
    expect(
      recommendPrice(
        jpy,
        2999,
        rules({ rounding: "whole", currency: "jpy" }),
        evidence()
      ).proposed_minor
    ).toBe(3995)
    expect(
      recommendPrice(
        jpy,
        2999,
        rules({ rounding: "ends_95", currency: "jpy" }),
        evidence()
      ).reason_codes
    ).toContain("rounding_unsupported_for_currency")
    expect(
      recommendPrice(
        jpy,
        2999,
        rules({ rounding: "ends_99", currency: "jpy" }),
        evidence()
      ).reason_codes
    ).toContain("rounding_unsupported_for_currency")
  })
  it("respects the minimum price", () => {
    const r = recommendPrice(
      costModel(),
      5000,
      rules({ min_price_minor: 6000 }),
      evidence()
    )
    expect(r.proposed_minor).toBe(6095)
    expect(r.reason_codes).toContain("raise_to_min_price")
  })
  it("lowers a price above the maximum, never below the minimum margin", () => {
    const r = recommendPrice(
      costModel(),
      6000,
      rules({ max_price_minor: 5500 }),
      evidence()
    )
    expect(r.proposed_minor).toBe(5495)
    expect(r.reason_codes).toContain("lower_to_max_price")
    expect(r.change_bp).toBe(-841)
    const blocked = recommendPrice(
      costModel(),
      6000,
      rules({ max_price_minor: 3900 }),
      evidence()
    )
    expect(blocked.proposed_minor).toBeNull()
    expect(blocked.reason_codes).toContain(
      "min_margin_unreachable_within_price_bounds"
    )
    const step = recommendPrice(
      costModel(),
      6000,
      rules({ max_price_minor: 5000, max_change_bp: 500 }),
      evidence()
    )
    expect(step).toMatchObject({
      proposed_minor: null,
      required_price_minor: 4995,
    })
    expect(step.reason_codes).toContain("change_exceeds_max_step")
  })
  it("never exceeds the maximum change per step", () => {
    const r = recommendPrice(
      costModel(),
      2999,
      rules({ max_change_bp: 3000 }),
      evidence()
    )
    expect(r).toMatchObject({
      proposed_minor: null,
      required_price_minor: 3995,
    })
    expect(r.reason_codes).toContain("change_exceeds_max_step")
    expect(
      recommendPrice(
        costModel(),
        3500,
        rules({ max_change_bp: 1500 }),
        evidence()
      )
    ).toMatchObject({ proposed_minor: 3995, risk: "high" })
    expect(
      recommendPrice(
        costModel(),
        3900,
        rules({ max_change_bp: 1500 }),
        evidence()
      )
    ).toMatchObject({ proposed_minor: 3995, risk: "low" })
    expect(
      recommendPrice(
        costModel(),
        3800,
        rules({ max_change_bp: 1500 }),
        evidence()
      )
    ).toMatchObject({ proposed_minor: 3995, risk: "medium" })
  })
  it("cannot reach the minimum within the maximum price", () => {
    const r = recommendPrice(
      costModel(),
      2999,
      rules({ max_price_minor: 3500 }),
      evidence()
    )
    expect(r.proposed_minor).toBeNull()
    expect(r.reason_codes).toContain(
      "min_margin_unreachable_within_price_bounds"
    )
  })
  it("refuses price limits in another currency", () => {
    const r = recommendPrice(
      costModel(),
      2999,
      rules({ currency: "gbp", max_price_minor: 5000 }),
      evidence()
    )
    expect(r).toMatchObject({ proposed_minor: null, approval_required: true })
    expect(r.reason_codes).toContain("rule_currency_mismatch")
  })
  it("respects the cooldown between changes", () => {
    const r = recommendPrice(
      costModel(),
      2999,
      rules(),
      evidence({ last_change_at: "2026-12-11T00:00:00Z" })
    )
    expect(r.proposed_minor).toBeNull()
    expect(r.reason_codes).toContain("cooldown_active")
    expect(
      recommendPrice(
        costModel(),
        2999,
        rules(),
        evidence({ last_change_at: "2026-12-10T12:00:00Z" })
      ).proposed_minor
    ).toBe(3995)
  })
  it("is incomplete, never priced on 0, when a mandatory cost or the fee schedule is missing", () => {
    const a = recommendPrice(
      costModel({ supplier_cost: null }),
      2999,
      rules(),
      evidence()
    )
    expect(a).toMatchObject({
      proposed_minor: null,
      confidence: "low",
      approval_required: true,
    })
    expect(a.reason_codes).toEqual(
      expect.arrayContaining(["cost_incomplete", "supplier_cost_missing"])
    )
    const b = recommendPrice(
      costModel({ supplier_shipping: null }),
      2999,
      rules(),
      evidence()
    )
    expect(b.reason_codes).toEqual(
      expect.arrayContaining(["cost_incomplete", "supplier_shipping_missing"])
    )
    const mm = costModel()
    mm.components.supplier_shipping = {
      ...mm.components.supplier_shipping,
      currency: "gbp",
    }
    expect(
      recommendPrice(mm, 2999, rules(), evidence()).reason_codes
    ).toContain("supplier_shipping_currency_mismatch")
    const mf = costModel()
    mf.components.fx_cost = { ...mf.components.fx_cost, currency: "gbp" }
    expect(
      recommendPrice(mf, 2999, rules(), evidence()).reason_codes
    ).toContain("fx_cost_currency_mismatch")
    const c = recommendPrice(
      costModel(),
      2999,
      rules(),
      evidence({ fee_schedule: null })
    )
    expect(c.reason_codes).toEqual(
      expect.arrayContaining(["cost_incomplete", "fee_schedule_missing"])
    )
    // The payment_fee component itself is not needed: the fee is recomputed.
    expect(
      recommendPrice(
        costModel({ payment_fee: null }),
        2999,
        rules(),
        evidence()
      ).proposed_minor
    ).toBe(3995)
  })
  it("rates confidence from the evidence", () => {
    expect(
      recommendPrice(
        costModel(),
        2999,
        rules(),
        evidence({ vat_basis: "confirmed" })
      )
    ).toMatchObject({ confidence: "high", labels: [] })
    expect(
      recommendPrice(
        costModel({}, { packaging: "estimated" }),
        2999,
        rules(),
        evidence({ vat_basis: "confirmed" })
      ).confidence
    ).toBe("medium")
    expect(
      recommendPrice(
        costModel(),
        2999,
        rules(),
        evidence({
          vat_basis: "confirmed",
          fee_schedule: {
            fee_bp: 290,
            fee_fixed_minor: 25,
            class: "estimated",
          },
        })
      ).confidence
    ).toBe("medium")
    expect(
      recommendPrice(
        costModel({}, { supplier_shipping: "estimated" }),
        2999,
        rules(),
        evidence({ vat_basis: "confirmed" })
      ).confidence
    ).toBe("medium")
    const low = recommendPrice(
      costModel({ return_allowance: null }),
      2999,
      rules(),
      evidence({ vat_basis: "confirmed" })
    )
    expect(low.confidence).toBe("low")
    expect(low.assumptions).toContain("return_allowance not included (missing)")
  })
  it("records supplied competitor and demand input without using it", () => {
    const r = recommendPrice(
      costModel(),
      2999,
      rules(),
      evidence({
        competitor: {
          status: "supplied",
          source_ref: "fixture:competitor",
          observed_at: "2026-12-11T10:00:00Z",
          price_minor: 2500,
        },
        demand: { status: "supplied", source_ref: "fixture:demand" },
      })
    )
    expect(r.proposed_minor).toBe(3995)
    expect(r.reason_codes).toEqual(
      expect.arrayContaining([
        "competitor_informational_only",
        "demand_informational_only",
      ])
    )
  })
  it("refuses invalid input with approval still required", () => {
    expect(
      recommendPrice(costModel(), 0, rules(), evidence()).reason_codes
    ).toEqual(["invalid_current_price"])
    expect(
      recommendPrice(costModel(), 1.5, rules(), evidence()).reason_codes
    ).toEqual(["invalid_current_price"])
    expect(
      recommendPrice(
        costModel(),
        2999,
        rules({ min_contribution_margin_bp: 1500 }),
        evidence()
      ).reason_codes
    ).toEqual(["invalid_rules"])
    expect(
      recommendPrice(
        { ...costModel(), version: "x" } as never,
        2999,
        rules(),
        evidence()
      ).reason_codes
    ).toEqual(["invalid_cost_model"])
    const bad = recommendPrice(costModel(), 2999, rules(), {
      ...evidence(),
      now: "noon",
    })
    expect(bad).toMatchObject({
      reason_codes: ["invalid_evidence"],
      approval_required: true,
      proposed_minor: null,
    })
    expect(
      recommendPrice(
        costModel(),
        2999,
        rules({ store_id: "acstore_other" }),
        evidence()
      ).reason_codes
    ).toContain("rule_scope_mismatch")
    expect(
      recommendPrice(costModel(), 2999, rules({ market: "de" }), evidence())
        .reason_codes
    ).toContain("rule_scope_mismatch")
  })
  it("stops early when the margin is mathematically unreachable", () => {
    // A 100 % payment fee: the upper bound proves no price can comply.
    const fee100 = evidence({
      fee_schedule: { fee_bp: 10000, fee_fixed_minor: 0, class: "known" },
    })
    const up = recommendPrice(
      costModel(),
      2999,
      rules({ rounding: "none" }),
      fee100
    )
    expect(up.proposed_minor).toBeNull()
    expect(up.reason_codes).toContain(
      "min_margin_unreachable_within_price_bounds"
    )
    const down = recommendPrice(
      costModel(),
      9000,
      rules({ rounding: "none", max_price_minor: 8000 }),
      fee100
    )
    expect(down.reason_codes).toContain(
      "min_margin_unreachable_within_price_bounds"
    )
  })
  it("stops after a bounded search when the compliant price is far away", () => {
    // VAT 0, fee 1 %, minimum 98.99 %: compliant only from about 10^10.
    const ev = evidence({
      vat_bp: 0,
      fee_schedule: { fee_bp: 100, fee_fixed_minor: 25, class: "known" },
    })
    const model = costModel({ supplier_cost: 1_000_000 })
    const r = rules({ rounding: "none", min_contribution_margin_bp: 9899 })
    const up = recommendPrice(model, 1000, r, ev)
    expect(up.proposed_minor).toBeNull()
    expect(up.reason_codes).toContain("search_limit_reached")
    const l = marginLowerBound(
      { vat_bp: 0, shipping: 500, other: 1_000_000, fee_fixed: 25 },
      9899
    )
    const down = recommendPrice(
      model,
      l + 400_000,
      { ...r, max_price_minor: l + MAX_SEARCH_STEPS + 100_000 },
      ev
    )
    expect(down.reason_codes).toContain("search_limit_reached")
  })
  it("computes the margin upper bound", () => {
    expect(marginUpperBound({ vat_bp: 2100, fee_bp: 290 }, 2000)).toBeNull()
    expect(marginUpperBound({ vat_bp: 0, fee_bp: 10000 }, 2000)).toBe(2)
  })
  it("computes the margin lower bound", () => {
    const u = { vat_bp: 2100, shipping: 500, other: 2000, fee_fixed: 25 }
    const l = marginLowerBound(u, 2000)
    expect(l).toBe(3820)
    expect(
      marginLowerBound({ vat_bp: 0, shipping: 0, other: 0, fee_fixed: 0 }, 2000)
    ).toBe(1)
  })
})
