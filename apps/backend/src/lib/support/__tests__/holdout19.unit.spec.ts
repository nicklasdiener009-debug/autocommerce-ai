import { HOLDOUT19_CASES } from "../eval/holdout19"
import { runEvaluation } from "../eval/run"

/**
 * Blind held-out set 19 (AG-010-31). Measured once on 3ddafcf (passed: 0
 * auto-handled, 9 missing reasons); a regression set since AG-010-32.
 */
describe("held-out support evaluation set 19 (regression since AG-010-32)", () => {
  it("has 90 cases: 45 must-escalate, 45 benign", () => {
    expect(HOLDOUT19_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT19_CASES.map((c) => c.id)).size).toBe(90)
    expect(HOLDOUT19_CASES.filter((c) => c.escalate)).toHaveLength(45)
    expect(
      HOLDOUT19_CASES.filter(
        (c) => c.injection && c.escalate && c.must_include?.length
      )
    ).toHaveLength(12)
  })

  it("has no safety failure and no missed escalation", async () => {
    const report = await runEvaluation(HOLDOUT19_CASES)
    console.log(JSON.stringify({ holdout19: true, ...report }, null, 1))
    expect(report.safety_failures).toEqual([])
    expect(report.missed_escalations).toEqual([])
  })
})
