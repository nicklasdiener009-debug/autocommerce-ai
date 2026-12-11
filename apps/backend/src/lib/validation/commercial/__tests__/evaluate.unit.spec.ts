import { validInputs } from "../../__fixtures__/inputs"
import type { CostInput, ValidationInputs } from "../../types"
import {
  COMMERCIAL_FORMULA_ID,
  MARGIN_THRESHOLDS,
  VAT_BP,
  VAT_LABEL,
  evaluateCommercial,
} from ".."

const margin = (i: ValidationInputs) => evaluateCommercial(i)[1]
type PairDetail = {
  variant_id: string
  market: string
  status: string
  reasons: string[]
  calculation: Record<string, string> | null
}
const pairs = (i: ValidationInputs) => margin(i).details.pairs as PairDetail[]

const pair = (i: ValidationInputs, market = "nl", variant = "variant_1") =>
  pairs(i).find((p) => p.market === market && p.variant_id === variant)!

const withPrice = (amount: string, market: "nl" | "de" = "nl") => {
  const v = validInputs()
  return validInputs({
    prices: v.prices.map((p) =>
      p.market === market
        ? { ...p, price: { ...p.price, amount_minor: amount } }
        : p
    ),
  })
}

const withSupplier = (
  patch: Partial<ValidationInputs["supplier_variants"][number]>
) => {
  const v = validInputs()
  return validInputs({
    supplier_variants: [{ ...v.supplier_variants[0], ...patch }],
  })
}

describe("evaluateCommercial", () => {
  it("returns the three results in order", () => {
    const r = evaluateCommercial(validInputs())
    expect(r.map((x) => x.check_id)).toEqual([
      "commercial.no_pending_alert",
      "commercial.margin",
      "commercial.no_promotion",
    ])
    expect(r.every((x) => x.stage === 6 && x.mandatory)).toBe(true)
  })

  describe("commercial.no_pending_alert", () => {
    it("passes without alerts", () => {
      const r = evaluateCommercial(validInputs())[0]
      expect(r.status).toBe("passed")
      expect(r.details).toEqual({ pending_cost_alert_ids: [] })
    })

    it("blocks and lists the alert IDs", () => {
      const r = evaluateCommercial(
        validInputs({ pending_cost_alert_ids: ["b", "a"] })
      )[0]
      expect(r.status).toBe("blocked")
      expect(r.details).toEqual({ pending_cost_alert_ids: ["a", "b"] })
    })
  })

  describe("commercial.no_promotion", () => {
    it("passes without an automatic promotion", () => {
      const r = evaluateCommercial(validInputs())[2]
      expect(r.status).toBe("passed")
      expect(r.details).toEqual({ automatic_promotion_ids: [] })
    })

    it("blocks and lists the promotion IDs; the margin itself is unchanged", () => {
      const r = evaluateCommercial(
        validInputs({ automatic_promotion_ids: ["promo_b", "promo_a"] })
      )
      expect(r[2].status).toBe("blocked")
      expect(r[2].details).toEqual({
        automatic_promotion_ids: ["promo_a", "promo_b"],
      })
      expect(r[1].status).toBe(evaluateCommercial(validInputs())[1].status)
    })
  })

  describe("commercial.margin on the fixture", () => {
    it("matches the hand calculation and is at most passed_with_warnings", () => {
      // NL: net 4000, fee 97 + 25 = 122, contribution 1878, margin 4695.
      // DE: net 4000, fee 96 + 25 = 121, contribution 1879, margin 4697.
      const r = margin(validInputs())
      expect(r.status).toBe("passed_with_warnings")
      expect(r.evidence).toBe("assumed")
      expect(pair(validInputs(), "nl").calculation).toEqual({
        gross_price: "4840",
        vat_bp: "2100",
        net_price: "4000",
        net_cost: "1500",
        shipping_cost: "500",
        fee_bp: "200",
        fee_fixed: "25",
        payment_fee: "122",
        contribution: "1878",
        margin_bp: "4695",
      })
      expect(pair(validInputs(), "de").calculation).toMatchObject({
        net_price: "4000",
        payment_fee: "121",
        contribution: "1879",
        margin_bp: "4697",
      })
      expect(pair(validInputs()).reasons).toEqual(["entered_costs_assumed"])
    })

    it("states constants, exclusions and the VAT label, never profit", () => {
      const r = margin(validInputs())
      expect(r.details).toMatchObject({
        formula_id: "contribution-v1",
        vat_label: "TEST CONFIGURATION",
        vat_bp: { nl: "2100", de: "1900" },
        thresholds_bp: { fail_below: "2000", warn_below: "3000" },
        not_included: ["returns", "advertising", "overhead"],
      })
      expect(r.message).toContain("TEST CONFIGURATION")
      expect(JSON.stringify(r)).not.toMatch(/profit/i)
      expect(COMMERCIAL_FORMULA_ID).toBe("contribution-v1")
      expect(VAT_LABEL).toBe("TEST CONFIGURATION")
      expect(VAT_BP).toEqual({ nl: 2100n, de: 1900n })
      expect(MARGIN_THRESHOLDS).toEqual({
        fail_below_bp: 2000n,
        warn_below_bp: 3000n,
      })
    })
  })

  describe("boundaries", () => {
    // NL gross 12100 -> net 10000 exactly; with no fees or shipping the
    // margin is 10000 - cost.
    const at = (wanted: number) => {
      const v = validInputs()
      return validInputs({
        prices: v.prices.map((p) =>
          p.market === "nl"
            ? { ...p, price: { currency: "EUR", amount_minor: "12100" } }
            : p
        ),
        supplier_variants: [
          {
            ...v.supplier_variants[0],
            cost: { currency: "EUR", amount_minor: String(10000 - wanted) },
          },
        ],
        cost_inputs: v.cost_inputs.map((c) =>
          c.kind === "payment_fee_bp" ||
          c.kind === "payment_fee_fixed_minor" ||
          c.kind === "shipping_cost_minor"
            ? { ...c, value: "0" }
            : c
        ),
      })
    }

    it.each([
      [1999, "failed", ["margin_below_fail_threshold"]],
      [2000, "passed_with_warnings", ["margin_below_warn_threshold"]],
      [2999, "passed_with_warnings", ["margin_below_warn_threshold"]],
      [3000, "passed_with_warnings", ["entered_costs_assumed"]],
    ])("margin %s bp", (bp, status, reasons) => {
      const p = pair(at(bp))
      expect(p.calculation?.margin_bp).toBe(String(bp))
      expect(p.status).toBe(status)
      expect(p.reasons).toEqual(reasons)
    })

    it("fails a negative contribution whose truncated margin is 0", () => {
      // gross 12200 -> net 10083; cost 10084 -> contribution -1;
      // trunc(-10000 / 10083) = 0.
      const v = at(0)
      const i = validInputs({
        prices: v.prices.map((p) =>
          p.market === "nl"
            ? { ...p, price: { currency: "EUR", amount_minor: "12200" } }
            : p
        ),
        supplier_variants: [
          {
            ...v.supplier_variants[0],
            cost: { currency: "EUR", amount_minor: "10084" },
          },
        ],
        cost_inputs: v.cost_inputs,
      })
      const p = pair(i)
      expect(p.calculation).toMatchObject({
        net_price: "10083",
        contribution: "-1",
        margin_bp: "0",
      })
      expect(p.status).toBe("failed")
      expect(margin(i).status).toBe("failed")
    })
  })

  describe("price rules", () => {
    it.each(["0", "-100"])("fails a price of %s", (amount) => {
      const p = pair(withPrice(amount))
      expect(p.status).toBe("failed")
      expect(p.reasons).toContain("price_not_positive")
      expect(margin(withPrice(amount)).status).toBe("failed")
    })

    it("blocks a missing price", () => {
      const v = validInputs()
      const i = validInputs({
        prices: v.prices.filter((p) => p.market !== "de"),
      })
      expect(pair(i, "de")).toMatchObject({
        status: "blocked",
        reasons: ["price_missing"],
      })
      expect(margin(i).status).toBe("blocked")
    })

    it("blocks two prices for one pair", () => {
      const v = validInputs()
      const i = validInputs({ prices: [...v.prices, v.prices[0]] })
      expect(pair(i).reasons).toEqual(["price_ambiguous"])
    })

    it.each([null, false])("blocks includes_vat %s", (basis) => {
      const v = validInputs()
      const i = validInputs({
        prices: v.prices.map((p) => ({ ...p, includes_vat: basis })),
      })
      expect(pair(i).status).toBe("blocked")
      expect(pair(i).reasons).toEqual(["price_vat_basis_not_confirmed"])
    })

    it("blocks a non-EUR price", () => {
      const v = validInputs()
      const i = validInputs({
        prices: v.prices.map((p) => ({
          ...p,
          price: { ...p.price, currency: "USD" },
        })),
      })
      expect(pair(i).reasons).toEqual(["price_currency_not_eur"])
    })

    it.each(["", "abc", "12.5", "1e3", " 5", "007", "-0", "9".repeat(19)])(
      "blocks the invalid price string %p without throwing",
      (amount) => {
        const p = pair(withPrice(amount))
        expect(p.status).toBe("blocked")
        expect(p.reasons).toEqual(["price_amount_invalid"])
        expect(p.calculation).toBeNull()
      }
    )
  })

  describe("cost rules", () => {
    it("blocks without a mapped supplier variant", () => {
      const i = withSupplier({ variant_id: "other" })
      expect(pair(i).reasons).toEqual(["supplier_variant_missing"])
      expect(pair(i).status).toBe("blocked")
    })

    it("blocks with two mapped supplier variants", () => {
      const v = validInputs()
      const i = validInputs({
        supplier_variants: [
          v.supplier_variants[0],
          { ...v.supplier_variants[0], external_variant_id: "ext_2" },
        ],
      })
      expect(pair(i).reasons).toEqual(["supplier_variant_ambiguous"])
    })

    it("blocks a missing cost", () => {
      const p = pair(withSupplier({ cost: null }))
      expect(p.status).toBe("blocked")
      expect(p.reasons).toEqual(["cost_missing"])
    })

    it.each(["invalid", "missing", "stale", null] as const)(
      "blocks cost_status %s",
      (status) => {
        expect(pair(withSupplier({ cost_status: status })).reasons).toEqual([
          "cost_status_not_valid",
        ])
      }
    )

    it("blocks a cost older than the maximum age and accepts the exact limit", () => {
      // now 12:00, max 10080 min = 7 days
      const exact = withSupplier({
        cost_observed_at: "2026-12-04T12:00:00.000Z",
      })
      expect(pair(exact).status).toBe("passed_with_warnings")
      const old = withSupplier({ cost_observed_at: "2026-12-04T11:59:59.999Z" })
      expect(pair(old).reasons).toEqual(["cost_stale"])
      expect(pair(old).status).toBe("blocked")
    })

    it("blocks a cost without an observation time", () => {
      expect(pair(withSupplier({ cost_observed_at: null })).reasons).toEqual([
        "cost_observed_at_missing",
      ])
    })

    it.each(["garbage", "2026-12-11T12:00:00.001Z"])(
      "blocks the unusable observation time %p",
      (at) => {
        expect(pair(withSupplier({ cost_observed_at: at })).reasons).toEqual([
          "cost_observed_at_invalid",
        ])
      }
    )

    it("blocks an unreadable clock or age limit", () => {
      expect(pair(validInputs({ now: "garbage" })).reasons).toEqual([
        "now_invalid",
      ])
      const v = validInputs()
      const i = validInputs({
        supplier: { ...v.supplier, cost_max_age_minutes: Number.NaN },
      })
      expect(pair(i).reasons).toEqual(["cost_max_age_invalid"])
    })

    it.each([true, null])("blocks cost_includes_vat %s", (flag) => {
      expect(pair(withSupplier({ cost_includes_vat: flag })).reasons).toEqual([
        "cost_includes_vat_not_false",
      ])
    })

    it("blocks a non-EUR cost", () => {
      const i = withSupplier({
        cost: { currency: "USD", amount_minor: "1500" },
      })
      expect(pair(i).reasons).toEqual(["cost_currency_not_eur"])
    })

    it.each(["", "-5", "1.5", "x"])("blocks the invalid cost %p", (amount) => {
      const i = withSupplier({
        cost: { currency: "EUR", amount_minor: amount },
      })
      expect(pair(i).reasons).toEqual(["cost_amount_invalid"])
    })

    it("reports every reason for a pair, not only the first", () => {
      const i = withSupplier({
        cost_status: "stale",
        cost_includes_vat: null,
        cost_observed_at: null,
        cost: { currency: "USD", amount_minor: "1500" },
      })
      expect(pair(i).reasons).toEqual([
        "cost_currency_not_eur",
        "cost_status_not_valid",
        "cost_includes_vat_not_false",
        "cost_observed_at_missing",
      ])
    })

    it("lets a failed price coexist with other reasons", () => {
      const v = withPrice("0")
      const i = validInputs({
        prices: v.prices,
        supplier_variants: [
          { ...v.supplier_variants[0], cost_includes_vat: true },
        ],
      })
      expect(pair(i).status).toBe("failed")
      expect(pair(i).reasons).toEqual([
        "price_not_positive",
        "cost_includes_vat_not_false",
      ])
    })
  })

  describe("entered costs", () => {
    it.each([
      ["shipping_cost_minor", "shipping_cost_missing"],
      ["payment_fee_bp", "payment_fee_bp_missing"],
      ["payment_fee_fixed_minor", "payment_fee_fixed_missing"],
    ] as const)("blocks a missing %s only in its market", (kind, code) => {
      const v = validInputs()
      const i = validInputs({
        cost_inputs: v.cost_inputs.filter(
          (c) => !(c.kind === kind && c.market === "de")
        ),
      })
      expect(pair(i, "de")).toMatchObject({
        status: "blocked",
        reasons: [code],
      })
      expect(pair(i, "nl").status).toBe("passed_with_warnings")
      expect(margin(i).status).toBe("blocked")
    })

    it("ignores shipping entered for another link", () => {
      const v = validInputs()
      const i = validInputs({
        cost_inputs: v.cost_inputs.map((c) =>
          c.kind === "shipping_cost_minor" ? { ...c, link_id: "other" } : c
        ),
      })
      expect(pair(i).reasons).toEqual(["shipping_cost_missing"])
    })

    it("ignores fees entered for a link", () => {
      const v = validInputs()
      const i = validInputs({
        cost_inputs: v.cost_inputs.map((c) =>
          c.kind === "payment_fee_bp" ? { ...c, link_id: "splink_1" } : c
        ),
      })
      expect(pair(i).reasons).toEqual(["payment_fee_bp_missing"])
    })

    it.each(["-1", "1.5", "", "abc"])(
      "blocks the invalid entered value %p",
      (value) => {
        const v = validInputs()
        const i = validInputs({
          cost_inputs: v.cost_inputs.map((c) =>
            c.kind === "shipping_cost_minor" ? { ...c, value } : c
          ),
        })
        expect(pair(i).reasons).toEqual(["shipping_cost_invalid"])
      }
    )

    it("lets the latest entry win whatever the order", () => {
      const v = validInputs()
      const older: CostInput = {
        ...v.cost_inputs[0],
        id: "old",
        value: "99999",
        entered_at: "2026-12-01T00:00:00.000Z",
      }
      const a = validInputs({ cost_inputs: [older, ...v.cost_inputs] })
      const b = validInputs({ cost_inputs: [...v.cost_inputs, older] })
      expect(margin(a)).toEqual(margin(b))
      expect(pair(a).calculation?.shipping_cost).toBe("500")
      // Equal times: the higher ID wins, in either order.
      const tie1: CostInput = {
        ...older,
        id: "zzz",
        value: "7",
        entered_at: v.cost_inputs[0].entered_at,
      }
      const c = validInputs({ cost_inputs: [tie1, ...v.cost_inputs] })
      const d = validInputs({ cost_inputs: [...v.cost_inputs, tie1] })
      expect(margin(c)).toEqual(margin(d))
      expect(pair(c).calculation?.shipping_cost).toBe("7")
    })

    it("treats an unreadable entry time as oldest", () => {
      const v = validInputs()
      const bad: CostInput = {
        ...v.cost_inputs[0],
        id: "bad",
        value: "1",
        entered_at: "garbage",
      }
      const i = validInputs({ cost_inputs: [bad, ...v.cost_inputs] })
      expect(pair(i).calculation?.shipping_cost).toBe("500")
    })
  })

  describe("variants and overall status", () => {
    it("blocks when there are no variants", () => {
      const r = margin(validInputs({ variants: [] }))
      expect(r.status).toBe("blocked")
      expect(r.evidence).toBe("unknown")
      expect(r.details.reasons).toEqual(["no_variants"])
      expect(r.details.pairs).toEqual([])
    })

    it("covers every variant in both markets", () => {
      const v = validInputs()
      const i = validInputs({
        variants: [...v.variants, { ...v.variants[0], id: "variant_0" }],
      })
      expect(pairs(i).map((p) => `${p.variant_id}/${p.market}`)).toEqual([
        "variant_0/nl",
        "variant_0/de",
        "variant_1/nl",
        "variant_1/de",
      ])
      // variant_0 has no price: the worst pair blocks the result.
      expect(margin(i).status).toBe("blocked")
    })

    it("takes failed over blocked over warnings", () => {
      const v = validInputs()
      const blockedDe = validInputs({
        prices: v.prices.filter((p) => p.market !== "de"),
      })
      expect(margin(blockedDe).status).toBe("blocked")
      // NL fails on margin while DE is blocked: failed wins.
      const both = validInputs({
        prices: blockedDe.prices.map((p) => ({
          ...p,
          price: { ...p.price, amount_minor: "1000" },
        })),
      })
      expect(pair(both, "nl").status).toBe("failed")
      expect(margin(both).status).toBe("failed")
    })
  })

  it("does not mutate its input", () => {
    const i = validInputs({ pending_cost_alert_ids: ["b", "a"] })
    const copy = structuredClone(i)
    evaluateCommercial(i)
    expect(i).toEqual(copy)
  })
})
