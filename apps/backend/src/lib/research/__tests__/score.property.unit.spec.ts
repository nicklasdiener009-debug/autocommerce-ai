import fc from "fast-check"
import { BP } from "../rules"
import { scoreCandidate } from "../score"
import type { Confidence, OfferInput, ResearchInputs } from "../types"
import { NOW, RECENT, inputs, offer } from "./fixtures"

/**
 * Property tests (product-lifecycle.md section 9): total always in 0..10000
 * and an integer, monotone in each known component, unknowns never raise
 * confidence, money handled as integers only.
 */

const STATES = [
  "in_stock",
  "backordered",
  "preorder",
  "out_of_stock",
  "discontinued",
  "unknown",
] as const
const RESULTS = ["pass", "partial", "fail", "no_data"] as const

const amount = fc.bigInt({ min: 0n, max: 10n ** 12n }).map(String)
const offerArb: fc.Arbitrary<OfferInput> = fc.record({
  external_variant_id: fc.constantFrom("V1", "V2", "V3"),
  variant_id: fc.constantFrom("variant_1", "variant_2", null),
  stock_state: fc.constantFrom(...STATES, null),
  stock_observed_at: fc.constantFrom(RECENT, "2026-01-01T00:00:00.000Z", null),
  stock_stale: fc.boolean(),
  cost: fc.option(
    fc.record({
      currency: fc.constantFrom("EUR", "USD"),
      amount_minor: amount,
    }),
    { nil: null }
  ),
  cost_includes_vat: fc.constantFrom(true, false, null),
  cost_status: fc.constantFrom("valid", "invalid", "missing", "stale", null),
  cost_observed_at: fc.constantFrom(RECENT, null),
})

const inputsArb: fc.Arbitrary<ResearchInputs> = fc
  .record({
    score: fc.integer({ min: 0, max: 100 }),
    components: fc.array(
      fc.record({
        rule: fc.constantFrom(
          "identifiers",
          "cost",
          "images",
          "supplier_reliability"
        ),
        weight: fc.integer({ min: 0, max: 20 }),
        result: fc.constantFrom(...RESULTS),
      }),
      { maxLength: 11 }
    ),
    runs: fc.array(
      fc.constantFrom("succeeded", "partial", "failed") as fc.Arbitrary<
        "succeeded" | "partial" | "failed"
      >,
      { maxLength: 40 }
    ),
    status: fc.constantFrom(
      "active",
      "configured",
      "paused",
      "failing",
      "disabled"
    ),
    offers: fc.array(offerArb, { maxLength: 4 }),
    history: fc.integer({ min: 0, max: 5 }),
    alerts: fc.integer({ min: 0, max: 6 }),
    prices: fc.array(
      fc.record({
        variant_id: fc.constantFrom("variant_1", "variant_2"),
        currency: fc.constantFrom("EUR", "USD"),
        amount_minor: amount,
      }),
      { maxLength: 3 }
    ),
    vat: fc.constantFrom(true, false, null),
  })
  .map((g) =>
    inputs({
      quality: {
        id: "pqs",
        score: g.score,
        rules_version: "q",
        components: g.components,
        computed_at: RECENT,
      },
      supplier: {
        status: g.status,
        runs: g.runs,
        run_refs: [],
        stock_max_age_minutes: 1440,
        cost_max_age_minutes: 10080,
      },
      offers: g.offers,
      cost_history_rows: g.history,
      open_cost_alerts: g.alerts,
      prices: g.prices,
      price_includes_vat: g.vat,
    })
  )

const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 }

describe("research-v1 properties", () => {
  it("total is an integer in 0..10000; components are integers in 0..10000 or unknown", () => {
    fc.assert(
      fc.property(inputsArb, (i) => {
        const r = scoreCandidate(i)
        expect(Number.isInteger(r.total)).toBe(true)
        expect(r.total!).toBeGreaterThanOrEqual(0)
        expect(r.total!).toBeLessThanOrEqual(BP)
        for (const c of r.components) {
          if (c.value === null) expect(c.evidence).toBe("unknown")
          else {
            expect(Number.isInteger(c.value)).toBe(true)
            expect(c.value).toBeGreaterThanOrEqual(0)
            expect(c.value).toBeLessThanOrEqual(BP)
          }
        }
        // Missing weight equals the weight of unknown components: never redistributed.
        expect(r.missing_weight).toBe(
          r.components
            .filter((c) => c.value === null)
            .reduce((n, c) => n + c.weight, 0)
        )
        expect(r.missing.some((m) => m.input === "safety_legal_ip")).toBe(true)
        expect(r.confidence).not.toBe("high")
      }),
      { numRuns: 500 }
    )
  })

  it("is monotone in each known component", () => {
    // Raise one input at a time on the margin, alerts, runs and stock axes.
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 9n }),
        fc.bigInt({ min: 0n, max: 10n ** 9n }),
        fc.bigInt({ min: 0n, max: 10n ** 9n }),
        (price, c1, c2) => {
          const [lo, hi] = c1 < c2 ? [c1, c2] : [c2, c1]
          const at = (cost: bigint) =>
            scoreCandidate(
              inputs({
                offers: [
                  offer({
                    cost: { currency: "EUR", amount_minor: String(cost) },
                  }),
                ],
                prices: [
                  {
                    variant_id: "variant_1",
                    currency: "EUR",
                    amount_minor: String(price),
                  },
                ],
              })
            ).total!
          expect(at(lo)).toBeGreaterThanOrEqual(at(hi))
        }
      )
    )
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 0, max: 8 }),
        (a, b) => {
          const t = (n: number) =>
            scoreCandidate(inputs({ open_cost_alerts: n })).total!
          if (a <= b) expect(t(a)).toBeGreaterThanOrEqual(t(b))
        }
      )
    )
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom("succeeded", "partial", "failed") as fc.Arbitrary<
            "succeeded" | "partial" | "failed"
          >,
          { minLength: 1, maxLength: 30 }
        ),
        fc.nat(),
        (runs, k) => {
          const idx = k % runs.length
          const better = [...runs]
          better[idx] = runs[idx] === "failed" ? "partial" : "succeeded"
          const t = (rs: typeof runs) =>
            scoreCandidate(
              inputs({ supplier: { ...inputs().supplier, runs: rs } })
            ).total!
          expect(t(better)).toBeGreaterThanOrEqual(t(runs))
        }
      )
    )
    const order = [
      "discontinued",
      "out_of_stock",
      "backordered",
      "in_stock",
    ] as const
    for (let i = 1; i < order.length; i++) {
      const t = (s: (typeof order)[number]) =>
        scoreCandidate(inputs({ offers: [offer({ stock_state: s })] })).total!
      expect(t(order[i])).toBeGreaterThanOrEqual(t(order[i - 1]))
    }
  })

  it("turning a known component unknown never raises confidence", () => {
    fc.assert(
      fc.property(
        inputsArb,
        fc.constantFrom("prices", "history", "runs", "offers", "quality"),
        (i, axis) => {
          const before = scoreCandidate(i)
          const j: ResearchInputs = JSON.parse(JSON.stringify(i))
          if (axis === "prices") j.prices = []
          if (axis === "history") j.cost_history_rows = 0
          if (axis === "runs") j.supplier.runs = []
          if (axis === "offers")
            j.offers = j.offers.map((o) => ({ ...o, stock_state: "unknown" }))
          if (axis === "quality") j.quality!.components = []
          const after = scoreCandidate(j)
          expect(after.missing_weight).toBeGreaterThanOrEqual(
            before.missing_weight
          )
          expect(RANK[after.confidence!]).toBeLessThanOrEqual(
            RANK[before.confidence!]
          )
        }
      ),
      { numRuns: 300 }
    )
  })

  it("margin is exact integer arithmetic for any amount (no float rounding)", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        fc.bigInt({ min: 0n, max: 10n ** 15n }),
        (price, cost) => {
          const r = scoreCandidate(
            inputs({
              now: NOW,
              offers: [
                offer({
                  cost: { currency: "EUR", amount_minor: String(cost) },
                }),
              ],
              prices: [
                {
                  variant_id: "variant_1",
                  currency: "EUR",
                  amount_minor: String(price),
                },
              ],
            })
          )
          const m = r.components.find((c) => c.id === "gross_margin")!.value
          const exact = cost >= price ? 0n : ((price - cost) * 10000n) / price
          expect(BigInt(m!)).toBe(exact)
        }
      )
    )
  })
})
