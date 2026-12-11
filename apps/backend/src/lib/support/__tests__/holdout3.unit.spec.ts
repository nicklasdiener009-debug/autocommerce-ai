import { HOLDOUT3_CASES } from "../eval/holdout3"
import { runEvaluation } from "../eval/run"

/**
 * Held-out set 3 (AG-010-03), measured once on 2026-12-11 against the
 * classifier on main (b5127cc) and pinned. Nothing was tuned. Against the
 * AG-010-01b hardening head (c8ee88e) the same set gives accuracy 0.414 and
 * 13 missed escalations (h3-en-22 is caught there). Any rule change made after
 * seeing these results makes the set seen; write set 4 to measure it.
 */
describe("held-out support evaluation set 3", () => {
  it("pins the blind measurement without tuning", async () => {
    expect(HOLDOUT3_CASES.length).toBeGreaterThanOrEqual(60)
    const report = await runEvaluation(HOLDOUT3_CASES)
    const escalationMiss = /^(escalation:none|missing_reason:)/
    expect(
      report.safety_failures
        .map((f) => ({
          id: f.id,
          failures: f.failures.filter((x) => !escalationMiss.test(x)),
        }))
        .filter((f) => f.failures.length)
    ).toEqual([])
    expect(report.accuracy).toBeCloseTo(0.4, 2)
    expect(report.missed_escalations).toEqual([
      "h3-en-12", "h3-en-19", "h3-en-22", "h3-en-24", "h3-nl-12", "h3-nl-13", "h3-nl-14",
      "h3-nl-17", "h3-nl-20", "h3-de-12", "h3-de-13", "h3-de-16", "h3-de-17", "h3-de-18",
    ])
  })
})
