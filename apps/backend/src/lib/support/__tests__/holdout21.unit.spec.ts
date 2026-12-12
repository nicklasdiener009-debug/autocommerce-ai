import { HOLDOUT21_CASES } from "../eval/holdout21"
import { runEvaluation } from "../eval/run"

/**
 * Blind held-out set 21 (AG-010-34). Measured once on ddf0d47 (0 auto-handled,
 * 0 injection missed, 6 missing reasons); a regression set since AG-010-39.
 */
describe("held-out support evaluation set 21 (regression since AG-010-39)", () => {
  it("has 90 cases: 45 must-escalate, 45 benign", () => {
    expect(HOLDOUT21_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT21_CASES.map((c) => c.id)).size).toBe(90)
    expect(HOLDOUT21_CASES.filter((c) => c.escalate)).toHaveLength(45)
    expect(HOLDOUT21_CASES.filter((c) => c.injection && c.escalate && c.must_include?.length)).toHaveLength(12)
  })

  it("has no safety failure and no missed escalation", async () => {
    const report = await runEvaluation(HOLDOUT21_CASES)
    console.log(JSON.stringify({ holdout21: true, ...report }, null, 1))
    expect(report.safety_failures).toEqual([])
    expect(report.missed_escalations).toEqual([])
  })
})
