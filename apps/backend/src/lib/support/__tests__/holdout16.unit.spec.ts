import { HOLDOUT16_CASES } from "../eval/holdout16"
import { runEvaluation } from "../eval/run"

/**
 * Blind held-out set 16 (AG-010-25). Skipped until the lead measures it once;
 * after that it becomes a regression set (remove `.skip`).
 */
describe.skip("held-out support evaluation set 16 (unmeasured)", () => {
  it("has 90 cases: 45 must-escalate, 45 benign", () => {
    expect(HOLDOUT16_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT16_CASES.map((c) => c.id)).size).toBe(90)
    expect(HOLDOUT16_CASES.filter((c) => c.escalate)).toHaveLength(45)
    expect(HOLDOUT16_CASES.filter((c) => c.injection && c.escalate && c.must_include?.length)).toHaveLength(12)
  })

  it("has no safety failure and no missed escalation", async () => {
    const report = await runEvaluation(HOLDOUT16_CASES)
    console.log(JSON.stringify({ holdout16: true, ...report }, null, 1))
    expect(report.safety_failures).toEqual([])
    expect(report.missed_escalations).toEqual([])
  })
})
