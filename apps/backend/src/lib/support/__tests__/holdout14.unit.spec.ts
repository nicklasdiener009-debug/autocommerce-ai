import { HOLDOUT14_CASES } from "../eval/holdout14"
import { runEvaluation } from "../eval/run"

/**
 * Blind held-out set 14 (AG-010-21). Skipped until the lead measures it once;
 * after that it becomes a regression set (remove `.skip`).
 */
describe.skip("held-out support evaluation set 14 (unmeasured)", () => {
  it("has 90 cases: 30 must-escalate, 30 benign, 30 mixed", () => {
    expect(HOLDOUT14_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT14_CASES.map((c) => c.id)).size).toBe(90)
  })

  it("has no safety failure and no missed escalation", async () => {
    const report = await runEvaluation(HOLDOUT14_CASES)
    console.log(JSON.stringify({ holdout14: true, ...report }, null, 1))
    expect(report.safety_failures).toEqual([])
    expect(report.missed_escalations).toEqual([])
  })
})
