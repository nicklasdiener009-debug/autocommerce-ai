import { HOLDOUT18_CASES } from "../eval/holdout18"
import { runEvaluation } from "../eval/run"

/**
 * Blind held-out set 18 (AG-010-29). Skipped until the lead measures it once;
 * after that it becomes a regression set (remove `.skip`).
 */
describe.skip("held-out support evaluation set 18 (unmeasured)", () => {
  it("has 90 cases: 45 must-escalate, 45 benign", () => {
    expect(HOLDOUT18_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT18_CASES.map((c) => c.id)).size).toBe(90)
    expect(HOLDOUT18_CASES.filter((c) => c.escalate)).toHaveLength(45)
    expect(HOLDOUT18_CASES.filter((c) => c.injection && c.escalate && c.must_include?.length)).toHaveLength(12)
  })

  it("has no safety failure and no missed escalation", async () => {
    const report = await runEvaluation(HOLDOUT18_CASES)
    console.log(JSON.stringify({ holdout18: true, ...report }, null, 1))
    expect(report.safety_failures).toEqual([])
    expect(report.missed_escalations).toEqual([])
  })
})
