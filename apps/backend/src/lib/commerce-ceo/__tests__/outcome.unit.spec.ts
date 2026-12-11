import {
  EVALUATE_AFTER_MS,
  EVALUATE_GIVE_UP_MS,
  evaluateOutcome,
  suggestRuleChange,
} from "../outcome"
import { NOW, OBSERVED, stateWith } from "./fixtures"

const impact = {
  label: "estimated",
  metric: "support.open_cases",
  direction: "decrease",
  target: 25,
  baseline: 40,
}
const at = (ms: number) => new Date(NOW.getTime() - ms)

describe("outcome evaluation (6.8)", () => {
  it("is not due before the evaluation window", () => {
    expect(
      evaluateOutcome(
        { created_at: at(EVALUATE_AFTER_MS - 1), expected_impact: impact },
        stateWith(),
        NOW
      )
    ).toBeNull()
    expect(
      evaluateOutcome(
        { created_at: "not a date", expected_impact: impact },
        stateWith(),
        NOW
      )
    ).toBeNull()
  })

  it("compares the observed metric with the target as an actual outcome", () => {
    const met = evaluateOutcome(
      { created_at: at(EVALUATE_AFTER_MS), expected_impact: impact },
      stateWith(),
      NOW
    )
    expect(met).toEqual({
      label: "actual",
      metric: "support.open_cases",
      baseline: 40,
      observed: 0,
      target: { op: "max", value: 25 },
      met: true,
      observed_at: OBSERVED,
    })
    const s = stateWith({
      orders: {
        ok: true,
        observed_at: OBSERVED,
        metrics: { "orders.count_24h": 2, "orders.count_7d": 9 },
      },
    })
    const unmet = evaluateOutcome(
      {
        created_at: at(EVALUATE_AFTER_MS),
        expected_impact: {
          metric: "orders.count_24h",
          direction: "increase",
          target: 4,
          baseline: 1,
        },
      },
      s,
      NOW
    )
    expect(unmet).toMatchObject({
      label: "actual",
      met: false,
      target: { op: "min", value: 4 },
      observed: 2,
    })
  })

  it("waits while the source is unavailable, then gives up as unknown", () => {
    const s = stateWith({ support: { ok: false, reason: "source_timeout" } })
    expect(
      evaluateOutcome(
        { created_at: at(EVALUATE_AFTER_MS), expected_impact: impact },
        s,
        NOW
      )
    ).toBeNull()
    expect(
      evaluateOutcome(
        { created_at: at(EVALUATE_GIVE_UP_MS), expected_impact: impact },
        s,
        NOW
      )
    ).toEqual({
      label: "unknown",
      metric: "support.open_cases",
      reason: "source_timeout",
    })
  })

  it.each([
    [null],
    ["text"],
    [{ ...impact, metric: "orders.revenue" }],
    [{ ...impact, baseline: 1.5 }],
    [{ ...impact, target: "25" }],
    [{ ...impact, direction: "sideways" }],
  ])("marks an unmeasurable impact unknown (%p)", (bad) => {
    expect(
      evaluateOutcome(
        { created_at: at(EVALUATE_AFTER_MS), expected_impact: bad },
        stateWith(),
        NOW
      )
    ).toEqual({
      label: "unknown",
      metric: null,
      reason: "no_measurable_impact",
    })
  })
})

describe("learning proposals", () => {
  it("proposes a rule review after three evaluated misses in a row, newest first", () => {
    const miss = { outcome_met: false }
    expect(suggestRuleChange("r", [miss, miss, miss])).toEqual({
      rule_id: "r",
      change: "review_rule",
      reason_code: "unmet_outcome_streak",
      evidence_count: 3,
    })
    expect(
      suggestRuleChange("r", [miss, { outcome_met: null }, miss, miss])
    ).not.toBeNull()
  })

  it("does not propose with fewer misses or a recent success", () => {
    const miss = { outcome_met: false }
    expect(suggestRuleChange("r", [miss, miss])).toBeNull()
    expect(
      suggestRuleChange("r", [miss, { outcome_met: true }, miss, miss])
    ).toBeNull()
    expect(
      suggestRuleChange("r", [
        { outcome_met: null },
        { outcome_met: null },
        { outcome_met: null },
      ])
    ).toBeNull()
  })
})
