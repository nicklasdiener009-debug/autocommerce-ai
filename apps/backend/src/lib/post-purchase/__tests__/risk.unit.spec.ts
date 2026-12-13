import fc from "fast-check"
import {
  DEFAULT_RISK_RULES,
  RISK_REASON_CODES,
  RISK_RULE_VERSION,
  RiskInputError,
  assessOrderRisk,
  type RiskFacts,
} from "../../order-ops/risk"

const base = (over: Partial<RiskFacts> = {}): RiskFacts => ({
  order_id: "order_1",
  order_total_minor: 4_999,
  currency: "eur",
  billing_country: "NL",
  shipping_country: "NL",
  orders_in_window: 1,
  failed_payment_attempts: 0,
  ...over,
})

describe("assessOrderRisk (risk-v1)", () => {
  it("passes a plain order with no reasons", () => {
    const r = assessOrderRisk(base())
    expect(r).toMatchObject({
      rule_version: RISK_RULE_VERSION,
      order_id: "order_1",
      score: 0,
      level: "low",
      decision: "pass",
      reasons: [],
    })
  })

  it("address mismatch: billing and shipping country differ (medium, not review alone)", () => {
    const r = assessOrderRisk(
      base({ billing_country: "de", shipping_country: "NL" })
    )
    expect(r.reasons).toEqual(["address_mismatch"])
    expect(r.score).toBe(30)
    expect(r.level).toBe("medium")
    expect(r.decision).toBe("pass")
    expect(r.facts.billing_country).toBe("DE")
  })

  it("velocity: more orders in the window than allowed sends to review", () => {
    expect(assessOrderRisk(base({ orders_in_window: 3 })).decision).toBe("pass")
    const r = assessOrderRisk(base({ orders_in_window: 4 }))
    expect(r.reasons).toEqual(["velocity_exceeded"])
    expect(r.decision).toBe("risk_review")
    expect(r.level).toBe("high")
  })

  it("high value: at or above the currency threshold", () => {
    expect(
      assessOrderRisk(base({ order_total_minor: 49_999 })).reasons
    ).toEqual([])
    const r = assessOrderRisk(base({ order_total_minor: 50_000 }))
    expect(r.reasons).toEqual(["high_value"])
    expect(r.decision).toBe("pass")
  })

  it("repeated failed payments: at the limit sends to review", () => {
    expect(
      assessOrderRisk(base({ failed_payment_attempts: 2 })).reasons
    ).toEqual([])
    const r = assessOrderRisk(base({ failed_payment_attempts: 3 }))
    expect(r.reasons).toEqual(["repeated_failed_payments"])
    expect(r.decision).toBe("risk_review")
  })

  it("two medium signals reach the review score", () => {
    const r = assessOrderRisk(
      base({ billing_country: "BE", order_total_minor: 80_000 })
    )
    expect(r.reasons).toEqual(["address_mismatch", "high_value"])
    expect(r.score).toBe(60)
    expect(r.decision).toBe("risk_review")
    expect(r.level).toBe("medium")
  })

  it("all signals cap the score at 100, sorted by weight", () => {
    const r = assessOrderRisk(
      base({
        billing_country: "BE",
        order_total_minor: 80_000,
        orders_in_window: 9,
        failed_payment_attempts: 9,
      })
    )
    expect(r.score).toBe(100)
    expect(r.reasons).toEqual([
      "velocity_exceeded",
      "repeated_failed_payments",
      "address_mismatch",
      "high_value",
    ])
  })

  it("unknown facts are reasons, never guesses, and weigh nothing", () => {
    const r = assessOrderRisk(
      base({
        billing_country: null,
        shipping_country: null,
        orders_in_window: null,
        failed_payment_attempts: null,
        currency: "usd",
      })
    )
    expect(r.decision).toBe("pass")
    expect(r.score).toBe(0)
    expect(r.reasons).toEqual([
      "billing_country_unknown",
      "shipping_country_unknown",
      "velocity_unknown",
      "failed_payments_unknown",
      "high_value_threshold_unknown",
    ])
  })

  it("rejects any extra fact, so no sensitive characteristic can be passed", () => {
    for (const extra of ["gender", "age", "nationality", "name", "email"]) {
      expect(() =>
        assessOrderRisk({ ...base(), [extra]: "x" } as unknown as RiskFacts)
      ).toThrow(RiskInputError)
    }
  })

  it("rejects malformed facts and rules", () => {
    expect(() => assessOrderRisk(base({ order_total_minor: 1.5 }))).toThrow(
      /order_total_minor/
    )
    expect(() => assessOrderRisk(base({ currency: "EUR" }))).toThrow(
      RiskInputError
    )
    expect(() =>
      assessOrderRisk(base(), { ...DEFAULT_RISK_RULES, review_score: 0 })
    ).toThrow(/rules/)
    try {
      assessOrderRisk(base({ order_id: "" }))
    } catch (e) {
      expect((e as RiskInputError).code).toBe("invalid_request")
      expect((e as RiskInputError).status).toBe(400)
    }
  })

  it("custom rules apply", () => {
    const r = assessOrderRisk(base({ order_total_minor: 1_000 }), {
      high_value_minor: { eur: 1_000 },
      velocity_max_orders: 1,
      failed_payments_max: 1,
      review_score: 30,
    })
    expect(r.reasons).toEqual(["high_value"])
    expect(r.decision).toBe("risk_review")
  })

  it("property: deterministic, bounded, and reasons are known codes", () => {
    const country = fc.option(fc.constantFrom("NL", "DE", "BE", "FR"), {
      nil: null,
    })
    const count = fc.option(fc.integer({ min: 0, max: 20 }), { nil: null })
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        country,
        country,
        count,
        count,
        (total, b, s, v, f) => {
          const facts = base({
            order_total_minor: total,
            billing_country: b,
            shipping_country: s,
            orders_in_window: v,
            failed_payment_attempts: f,
          })
          const a = assessOrderRisk(facts)
          const c = assessOrderRisk(facts)
          expect(c).toEqual(a)
          expect(a.score).toBeGreaterThanOrEqual(0)
          expect(a.score).toBeLessThanOrEqual(100)
          for (const r of a.reasons) expect(RISK_REASON_CODES).toContain(r)
          expect(new Set(a.reasons).size).toBe(a.reasons.length)
          if (a.level === "high")
            expect(a.score >= 70 || a.decision === "risk_review").toBe(true)
        }
      )
    )
  })
})

describe("B135-03 new-customer value and card velocity (risk-v2)", () => {
  it("a new customer's order at or above the threshold always goes to review", () => {
    const r = assessOrderRisk(
      base({ previous_orders: 0, order_total_minor: 15_000 })
    )
    expect(RISK_RULE_VERSION).toBe("risk-v2")
    expect(r.decision).toBe("risk_review")
    expect(r.reasons).toContain("new_customer_high_value")
    expect(
      assessOrderRisk(base({ previous_orders: 0, order_total_minor: 14_999 }))
        .decision
    ).toBe("pass")
    // A returning customer with the same order passes.
    expect(
      assessOrderRisk(base({ previous_orders: 1, order_total_minor: 15_000 }))
        .decision
    ).toBe("pass")
  })

  it("unknown history is a reason that weighs nothing; omitted facts are not evaluated", () => {
    const r = assessOrderRisk(
      base({ previous_orders: null, order_total_minor: 90_000 })
    )
    expect(r.reasons).toContain("customer_history_unknown")
    expect(r.reasons).not.toContain("new_customer_high_value")
    const old = assessOrderRisk(base())
    expect(old.reasons).not.toContain("customer_history_unknown")
    expect(old.reasons).not.toContain("card_velocity_unknown")
  })

  it("more orders with one card hash than the limit goes to review", () => {
    const hash = "a".repeat(64)
    expect(
      assessOrderRisk(
        base({ card_fingerprint_hash: hash, card_orders_in_window: 3 })
      ).decision
    ).toBe("pass")
    const r = assessOrderRisk(
      base({ card_fingerprint_hash: hash, card_orders_in_window: 4 })
    )
    expect(r.decision).toBe("risk_review")
    expect(r.reasons).toContain("card_velocity_exceeded")
    expect(
      assessOrderRisk(
        base({ card_fingerprint_hash: null, card_orders_in_window: null })
      ).reasons
    ).toContain("card_velocity_unknown")
  })

  it("thresholds are configurable and the card hash must be a hash, never a raw value", () => {
    const rules = {
      ...DEFAULT_RISK_RULES,
      new_customer_high_value_minor: { eur: 5_000 },
      card_velocity_max_orders: 1,
    }
    expect(
      assessOrderRisk(
        base({ previous_orders: 0, order_total_minor: 5_000 }),
        rules
      ).decision
    ).toBe("risk_review")
    expect(
      assessOrderRisk(base({ card_orders_in_window: 2 }), rules).reasons
    ).toContain("card_velocity_exceeded")
    expect(() =>
      assessOrderRisk(base({ card_fingerprint_hash: "fp_raw123" }))
    ).toThrow(RiskInputError)
    expect(() =>
      assessOrderRisk(base(), {
        ...DEFAULT_RISK_RULES,
        card_velocity_max_orders: 0,
      })
    ).toThrow(RiskInputError)
  })

  it("the address mismatch flag stays a medium signal (not a hold on its own)", () => {
    const r = assessOrderRisk(
      base({ billing_country: "DE", shipping_country: "NL" })
    )
    expect(r.reasons).toContain("address_mismatch")
    expect(r.decision).toBe("pass")
  })
})
