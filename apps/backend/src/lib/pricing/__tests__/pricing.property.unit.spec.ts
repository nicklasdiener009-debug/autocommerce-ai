import fc from "fast-check"
import { contribution as contributionV1 } from "../../validation/commercial/formula"
import {
  grossSales,
  marginLowerBound,
  netSales,
  recommendPrice,
  type PriceEvidence,
  type PricingRuleSet,
} from ".."
import { costModel, evidence, rules } from "./fixtures"

/** Independent margin check through contribution-v1 (BigInt). */
function marginAt(
  price: number,
  other: number,
  ship: number,
  ev: PriceEvidence
): number {
  const fee = ev.fee_schedule as NonNullable<PriceEvidence["fee_schedule"]>
  return Number(
    contributionV1({
      gross_price: BigInt(price),
      vat_bp: BigInt(ev.vat_bp),
      net_cost: BigInt(other),
      shipping_cost: BigInt(ship),
      fee_bp: BigInt(fee.fee_bp),
      fee_fixed: BigInt(fee.fee_fixed_minor),
    }).margin_bp
  )
}

const onGrid = (p: number, rounding: PricingRuleSet["rounding"]) =>
  rounding === "none" ||
  (rounding === "whole" && p % 100 === 0) ||
  (rounding === "ends_95" && p % 100 === 95) ||
  (rounding === "ends_99" && p % 100 === 99)

const scenario = fc.record({
  supplier: fc.integer({ min: 0, max: 50_000 }),
  ship: fc.integer({ min: 0, max: 5_000 }),
  packaging: fc.integer({ min: 0, max: 500 }),
  allowance: fc.integer({ min: 0, max: 1_000 }),
  vat: fc.constantFrom(0, 900, 1900, 2100),
  fee_bp: fc.integer({ min: 0, max: 500 }),
  fee_fixed: fc.integer({ min: 0, max: 50 }),
  margin: fc.integer({ min: 2000, max: 6000 }),
  current: fc.integer({ min: 1, max: 300_000 }),
  max_change: fc.integer({ min: 1, max: 20_000 }),
  rounding: fc.constantFrom<PricingRuleSet["rounding"]>(
    "ends_95",
    "ends_99",
    "whole",
    "none"
  ),
  min_price: fc.option(fc.integer({ min: 1, max: 100_000 }), {
    nil: undefined,
  }),
  max_span: fc.option(fc.integer({ min: 0, max: 200_000 }), { nil: undefined }),
})

describe("recommendPrice properties", () => {
  it("every proposal satisfies every rule; nothing proposed means a stated reason", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const model = costModel({
          supplier_cost: s.supplier,
          supplier_shipping: s.ship,
          packaging: s.packaging,
          return_allowance: s.allowance,
        })
        const max_price =
          s.max_span === undefined ? undefined : (s.min_price ?? 1) + s.max_span
        const r = rules({
          min_contribution_margin_bp: s.margin,
          max_change_bp: s.max_change,
          rounding: s.rounding,
          min_price_minor: s.min_price,
          max_price_minor: max_price,
        })
        const ev = evidence({
          vat_bp: s.vat,
          fee_schedule: {
            fee_bp: s.fee_bp,
            fee_fixed_minor: s.fee_fixed,
            class: "known",
          },
        })
        const out = recommendPrice(model, s.current, r, ev)
        const other = s.supplier + s.packaging + s.allowance

        expect(out.approval_required).toBe(true)
        expect(out.reason_codes.length).toBeGreaterThan(0)
        for (const v of [
          out.proposed_minor,
          out.change_bp,
          out.estimated_margin_bp,
          out.current_margin_bp,
          out.required_price_minor,
        ]) {
          if (v !== null) expect(Number.isSafeInteger(v)).toBe(true)
        }
        if (out.proposed_minor === null) {
          if (out.reason_codes.includes("current_price_compliant")) {
            expect(
              marginAt(s.current, other, s.ship, ev)
            ).toBeGreaterThanOrEqual(s.margin)
          }
          return
        }
        const p = out.proposed_minor
        // Margin after rounding is never below the minimum (independent check).
        expect(marginAt(p, other, s.ship, ev)).toBeGreaterThanOrEqual(s.margin)
        expect(out.estimated_margin_bp).toBe(marginAt(p, other, s.ship, ev))
        expect(onGrid(p, s.rounding)).toBe(true)
        expect(p).toBeGreaterThan(0)
        if (s.min_price !== undefined)
          expect(p).toBeGreaterThanOrEqual(s.min_price)
        if (max_price !== undefined) expect(p).toBeLessThanOrEqual(max_price)
        // |p - current| <= floor(current * max_change_bp / 10000)
        expect(
          BigInt(Math.abs(p - s.current)) * 10000n <=
            BigInt(s.current) * BigInt(s.max_change)
        ).toBe(true)
        expect(p).not.toBe(s.current)
      }),
      { numRuns: 400 }
    )
  })

  it("a raised price is the lowest compliant grid price within the window", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const model = costModel({
          supplier_cost: s.supplier,
          supplier_shipping: s.ship,
          packaging: 0,
          return_allowance: 0,
        })
        const r = rules({
          min_contribution_margin_bp: s.margin,
          max_change_bp: 20_000,
          rounding: s.rounding,
        })
        const ev = evidence({
          vat_bp: s.vat,
          fee_schedule: {
            fee_bp: s.fee_bp,
            fee_fixed_minor: s.fee_fixed,
            class: "known",
          },
        })
        const out = recommendPrice(model, s.current, r, ev)
        if (out.proposed_minor === null || out.proposed_minor < s.current)
          return
        const step = s.rounding === "none" ? 1 : 100
        for (
          let q = out.proposed_minor - step;
          q > s.current && q > out.proposed_minor - 50 * step;
          q -= step
        ) {
          expect(marginAt(q, s.supplier, s.ship, ev)).toBeLessThan(s.margin)
        }
      }),
      { numRuns: 200 }
    )
  })

  it("no price below the margin lower bound reaches the minimum margin", () => {
    fc.assert(
      fc.property(scenario, fc.integer({ min: 1, max: 1000 }), (s, below) => {
        const ev = evidence({
          vat_bp: s.vat,
          fee_schedule: {
            fee_bp: s.fee_bp,
            fee_fixed_minor: s.fee_fixed,
            class: "known",
          },
        })
        const l = marginLowerBound(
          {
            vat_bp: s.vat,
            shipping: s.ship,
            other: s.supplier,
            fee_fixed: s.fee_fixed,
          },
          s.margin
        )
        const p = l - below
        if (p >= 1)
          expect(marginAt(p, s.supplier, s.ship, ev)).toBeLessThan(s.margin)
      }),
      { numRuns: 400 }
    )
  })
})

describe("profitability properties", () => {
  it("sales stay integer and net sales never exceed gross sales", () => {
    const line = fc.record({
      unit_price_minor: fc.integer({ min: 0, max: 1_000_000 }),
      quantity: fc.integer({ min: 0, max: 100 }),
      discount_minor: fc.constant(0),
      vat_bp: fc.constantFrom(0, 900, 1900, 2100),
    })
    fc.assert(
      fc.property(fc.array(line, { maxLength: 20 }), (lines) => {
        const gross = grossSales(lines)
        const net = netSales(lines, 0)
        expect(Number.isSafeInteger(gross) && Number.isSafeInteger(net)).toBe(
          true
        )
        expect(net).toBeLessThanOrEqual(gross)
      })
    )
  })
})
