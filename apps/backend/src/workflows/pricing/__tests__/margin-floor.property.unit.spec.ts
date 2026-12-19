import fc from "fast-check"
import { contribution } from "../../../lib/validation/commercial/formula"
import { runPricingAlerts } from "../alerts"
import { evaluateAlerts } from "../../../modules/pricing/rules"
import { container } from "./fakes"
import { NOW, costModel, inputs } from "./fixtures"

/**
 * B182-04. Margin floor 20 % (D-030/D-043): no category overrides, a missing
 * cost counts as a breach. After any supplier price change, a listed price
 * below the floor is never silent: an alert (and, through the workflow, an
 * exception) is raised. Independent margin through contribution-v1 (BigInt).
 */
const S = "acstore_a"
const RUNS = { numRuns: 300 }
const FLOOR_BP = 2000

const ev = (vat: number, feeBp: number, feeFixed: number) => ({
  vat_bp: vat,
  vat_basis: "test_configuration" as const,
  fee_schedule: {
    fee_bp: feeBp,
    fee_fixed_minor: feeFixed,
    class: "known" as const,
  },
  competitor: { status: "unavailable" as const },
  demand: { status: "unavailable" as const },
})

const scenario = fc.record({
  supplier: fc.integer({ min: 1, max: 50_000 }),
  newSupplier: fc.integer({ min: 1, max: 80_000 }),
  ship: fc.integer({ min: 0, max: 3_000 }),
  price: fc.integer({ min: 1, max: 200_000 }),
  vat: fc.constantFrom(0, 900, 1900, 2100),
  feeBp: fc.integer({ min: 0, max: 500 }),
  feeFixed: fc.integer({ min: 0, max: 50 }),
})
type S = typeof scenario extends fc.Arbitrary<infer T> ? T : never

const build = (s: S, supplier: number | null) => {
  const base = inputs(S, "v1")
  base.cost_model = costModel(S, "v1", {
    supplier_cost: supplier,
    supplier_shipping: s.ship,
    payment_fee: 0,
  })
  base.evidence = ev(s.vat, s.feeBp, s.feeFixed)
  return base
}
const margin = (s: S, supplier: number, price: number) =>
  Number(
    contribution({
      gross_price: BigInt(price),
      vat_bp: BigInt(s.vat),
      net_cost: BigInt(supplier),
      shipping_cost: BigInt(s.ship),
      fee_bp: BigInt(s.feeBp),
      fee_fixed: BigInt(s.feeFixed),
    }).margin_bp
  )
const findings = (s: S, supplier: number | null, price: number) =>
  evaluateAlerts({
    inputs: build(s, supplier),
    cost_observed_at: NOW,
    current_minor: price,
    now: NOW,
    cost_max_age_s: 3600,
  })

describe("margin floor properties (B182-04)", () => {
  it("after a supplier price change a price under the floor always raises margin_below_minimum, and only then", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const breach = margin(s, s.newSupplier, s.price) < FLOOR_BP
        const kinds = findings(s, s.newSupplier, s.price).map((f) => f.kind)
        expect(kinds.includes("margin_below_minimum")).toBe(breach)
      }),
      RUNS
    )
  })

  it("a supplier price rise never clears a breach (monotone)", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const lo = Math.min(s.supplier, s.newSupplier)
        const hi = Math.max(s.supplier, s.newSupplier)
        const has = (c: number) =>
          findings(s, c, s.price).some((f) => f.kind === "margin_below_minimum")
        if (has(lo)) expect(has(hi)).toBe(true)
      }),
      RUNS
    )
  })

  it("the floor is 20 % for every store and variant: a fixed rule set, no override field", () => {
    const i = inputs(S, "any")
    expect(i.rule_set.min_contribution_margin_bp).toBe(FLOOR_BP)
    fc.assert(
      fc.property(fc.string(), (id) => {
        expect(inputs(S, id).rule_set.min_contribution_margin_bp).toBe(
          FLOOR_BP
        )
      }),
      { numRuns: 20 }
    )
  })

  it("a missing supplier cost is never silent at any price", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const kinds = findings(s, null, s.price).map((f) => f.kind)
        expect(kinds).toContain("cost_data_missing")
      }),
      RUNS
    )
  })

  it("workflow: every breach (price or missing cost) opens one exception, deduped on rerun", async () => {
    await fc.assert(
      fc.asyncProperty(
        scenario,
        fc.boolean(),
        async (s, missingCost) => {
          const t = container()
          t.pricing.snapshots = [
            {
              store_id: S,
              variant_id: "v1",
              region_id: null,
              proposal_id: "pprop_v1",
              inputs: build(s, missingCost ? null : s.newSupplier),
              cost_observed_at: NOW,
            },
          ] as never
          t.prices.prices.set(`${S}|v1|`, s.price)
          const breach =
            missingCost || margin(s, s.newSupplier, s.price) < FLOOR_BP
          const first = await runPricingAlerts(t.c, {
            now: NOW,
            cost_max_age_s: 3600,
          })
          expect(first.exceptions > 0).toBe(breach)
          const again = await runPricingAlerts(t.c, {
            now: NOW,
            cost_max_age_s: 3600,
          })
          expect(again.exceptions).toBe(0)
        }
      ),
      { numRuns: 100 }
    )
  })
})
