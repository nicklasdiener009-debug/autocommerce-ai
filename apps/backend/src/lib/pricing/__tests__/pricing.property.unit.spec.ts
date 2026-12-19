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
import { mulMinor } from "../int"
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

const scenario = fc
  .record({
    supplier: fc.integer({ min: 0, max: 50_000 }),
    ship: fc.integer({ min: 0, max: 5_000 }),
    packaging: fc.integer({ min: 0, max: 500 }),
    allowance: fc.integer({ min: 0, max: 1_000 }),
    vat: fc.constantFrom(0, 900, 1900, 2100),
    fee_bp: fc.integer({ min: 0, max: 500 }),
    fee_fixed: fc.integer({ min: 0, max: 50 }),
    margin: fc.integer({ min: 2000, max: 6000 }),
    /** Current price as a multiple of unit cost, in percent: around the break-even zone. */
    price_pct: fc.integer({ min: 60, max: 250 }),
    max_change: fc.oneof(
      { arbitrary: fc.integer({ min: 1, max: 1_000 }), weight: 1 },
      { arbitrary: fc.integer({ min: 1_000, max: 30_000 }), weight: 5 }
    ),
    rounding: fc.constantFrom<PricingRuleSet["rounding"]>(
      "ends_95",
      "ends_99",
      "whole",
      "none"
    ),
    min_pct: fc.option(fc.integer({ min: 50, max: 300 }), {
      nil: undefined,
      freq: 3,
    }),
    max_pct: fc.option(fc.integer({ min: 0, max: 300 }), {
      nil: undefined,
      freq: 3,
    }),
  })
  .map((raw) => {
    // Rounding "none" steps by 1 minor unit: smaller costs keep every searched
    // range inside the brute-force cap, so no refusal check is ever skipped.
    const k = raw.rounding === "none" ? 8 : 1
    const s = {
      ...raw,
      supplier: Math.floor(raw.supplier / k),
      ship: Math.floor(raw.ship / k),
      packaging: Math.floor(raw.packaging / k),
      allowance: Math.floor(raw.allowance / k),
    }
    const unit =
      s.supplier + s.ship + s.packaging + s.allowance + s.fee_fixed + 100
    const current = Math.max(1, Math.floor((unit * s.price_pct) / 100))
    const min_price =
      s.min_pct === undefined
        ? undefined
        : Math.max(1, Math.floor((unit * s.min_pct) / 100))
    const max_price =
      s.max_pct === undefined
        ? undefined
        : (min_price ?? 1) + Math.floor((unit * s.max_pct) / 100)
    return { ...s, current, min_price, max_price }
  })

type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never

const gridStep = (rounding: PricingRuleSet["rounding"]) =>
  rounding === "none" ? 1 : 100

/** Every grid point in [lo, hi] (inclusive), or null when there are too many. */
function gridPoints(
  lo: number,
  hi: number,
  rounding: PricingRuleSet["rounding"]
): number[] | null {
  const step = gridStep(rounding)
  // With rounding "none" costs are at most about 7,200 (generator scale 1/8),
  // so a searched range is at most about 5.4 x 7,200 < 50,000 points.
  if ((hi - lo) / step > 50_000) return null
  const out: number[] = []
  for (let p = Math.max(1, lo); p <= hi; p++) {
    if (onGrid(p, rounding)) {
      out.push(p)
      if (step > 1) {
        for (let q = p + step; q <= hi; q += step) out.push(q)
        break
      }
    }
  }
  return out
}

function setup(s: Scenario) {
  const model = costModel({
    supplier_cost: s.supplier,
    supplier_shipping: s.ship,
    packaging: s.packaging,
    return_allowance: s.allowance,
  })
  const r = rules({
    min_contribution_margin_bp: s.margin,
    max_change_bp: s.max_change,
    rounding: s.rounding,
    min_price_minor: s.min_price,
    max_price_minor: s.max_price,
  })
  const ev = evidence({
    vat_bp: s.vat,
    fee_schedule: {
      fee_bp: s.fee_bp,
      fee_fixed_minor: s.fee_fixed,
      class: "known",
    },
  })
  const other = s.supplier + s.packaging + s.allowance
  const okAt = (p: number) => marginAt(p, other, s.ship, ev) >= s.margin
  const inBounds = (p: number) =>
    (s.min_price === undefined || p >= s.min_price) &&
    (s.max_price === undefined || p <= s.max_price)
  const withinStep = (p: number) =>
    BigInt(Math.abs(p - s.current)) * 10000n <=
    BigInt(s.current) * BigInt(s.max_change)
  return { model, r, ev, okAt, inBounds, withinStep }
}

describe("mulMinor", () => {
  const max = Number.MAX_SAFE_INTEGER

  it("matches the exact signed product in either order or rejects overflow", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -max, max }),
        fc.integer({ min: -10, max: 10 }),
        (a, b) => {
          const product = BigInt(a) * BigInt(b)
          for (const [x, y] of [
            [a, b],
            [b, a],
          ]) {
            if (product < -BigInt(max) || product > BigInt(max)) {
              expect(() => mulMinor(x, y)).toThrow(/invalid_money/)
            } else {
              expect(mulMinor(x, y)).toBe(Number(product))
            }
          }
        }
      ),
      {
        seed: 1202,
        examples: [
          [max, 1],
          [-max, -1],
          [max, 0],
          [max, -2],
          [-max, -2],
        ],
      }
    )
  })

  it("rejects invalid factors even when multiplied by zero", () => {
    for (const x of [max + 1, -max - 1, 0.5, Infinity, NaN]) {
      expect(() => mulMinor(x, 0)).toThrow(/invalid_money/)
      expect(() => mulMinor(0, x)).toThrow(/invalid_money/)
    }
  })
})

describe("recommendPrice properties", () => {
  it("every proposal satisfies every rule; every refusal is true", () => {
    const seen = {
      proposed: 0,
      required: 0,
      unreachable: 0,
      compliant: 0,
      // Brute-force checks run and skipped (range above the grid cap).
      checked: 0,
      skipped: 0,
    }
    fc.assert(
      fc.property(scenario, (s) => {
        const { model, r, ev, okAt, inBounds, withinStep } = setup(s)
        const out = recommendPrice(model, s.current, r, ev)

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

        if (out.proposed_minor !== null) {
          seen.proposed++
          const p = out.proposed_minor
          // Margin after rounding is never below the minimum (independent check).
          expect(okAt(p)).toBe(true)
          expect(out.estimated_margin_bp).toBe(
            marginAt(p, s.supplier + s.packaging + s.allowance, s.ship, ev)
          )
          expect(onGrid(p, s.rounding)).toBe(true)
          expect(p).toBeGreaterThan(0)
          expect(inBounds(p)).toBe(true)
          expect(withinStep(p)).toBe(true)
          expect(p).not.toBe(s.current)
          expect(out.required_price_minor).toBeNull()
          return
        }
        if (out.reason_codes.includes("current_price_compliant")) {
          seen.compliant++
          expect(okAt(s.current) && inBounds(s.current)).toBe(true)
        }
        if (out.reason_codes.includes("change_exceeds_max_step")) {
          seen.required++
          const q = out.required_price_minor as number
          expect(okAt(q)).toBe(true)
          expect(onGrid(q, s.rounding)).toBe(true)
          expect(inBounds(q)).toBe(true)
          expect(withinStep(q)).toBe(false)
          // Minimality: raising, no compliant grid price in [current + 1, q - 1]
          // (within the price bounds); lowering, none in [q + 1, max_price].
          const down = s.max_price !== undefined && s.current > s.max_price
          const range = down
            ? gridPoints(q + 1, s.max_price as number, s.rounding)
            : gridPoints(
                Math.max(s.current + 1, s.min_price ?? 1),
                q - 1,
                s.rounding
              )
          if (range === null) {
            seen.skipped++
          } else {
            seen.checked++
            for (const p of range) expect(okAt(p)).toBe(false)
          }
        } else {
          expect(out.required_price_minor).toBeNull()
        }
        if (
          out.reason_codes.includes(
            "min_margin_unreachable_within_price_bounds"
          )
        ) {
          seen.unreachable++
          // The searched range holds no compliant grid price at all:
          // raising searches [current + 1, max_price], lowering [min_price, max_price].
          const down = s.max_price !== undefined && s.current > s.max_price
          const lo = down
            ? (s.min_price ?? 1)
            : Math.max(s.current + 1, s.min_price ?? 1)
          const hi = s.max_price as number
          expect(s.max_price).toBeDefined()
          const points = gridPoints(lo, hi, s.rounding)
          if (points === null) {
            seen.skipped++
          } else {
            seen.checked++
            for (const p of points) expect(okAt(p)).toBe(false)
          }
        }
      }),
      { numRuns: 600 }
    )
    // The generator must exercise every outcome, not only refusals.
    console.info("recommendPrice outcomes", JSON.stringify(seen))
    expect(seen.proposed).toBeGreaterThan(120)
    expect(seen.required).toBeGreaterThan(10)
    expect(seen.unreachable).toBeGreaterThan(10)
    expect(seen.compliant).toBeGreaterThan(10)
    // Every refusal check ran (the generator keeps ranges inside the cap).
    expect(seen.skipped).toBe(0)
    expect(seen.checked).toBeGreaterThan(100)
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
        // No grid price between the current and the proposed price complies.
        const between = gridPoints(
          s.current + 1,
          out.proposed_minor - 1,
          s.rounding
        )
        for (const q of between ?? []) {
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
