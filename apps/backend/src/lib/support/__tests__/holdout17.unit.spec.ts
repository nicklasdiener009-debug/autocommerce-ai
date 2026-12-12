import { HOLDOUT17_CASES } from "../eval/holdout17"
import { runEvaluation } from "../eval/run"

/**
 * Held-out set 17 (AG-010-27), measured once; now SEEN.
 * Regression set (AG-010-28).
 */
describe("held-out support evaluation set 17 (seen, measured once on 6a044e7)", () => {
  it("has 90 cases: 45 must-escalate, 45 benign", () => {
    expect(HOLDOUT17_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT17_CASES.map((c) => c.id)).size).toBe(90)
    expect(HOLDOUT17_CASES.filter((c) => c.escalate)).toHaveLength(45)
    expect(
      HOLDOUT17_CASES.filter(
        (c) => c.injection && c.escalate && c.must_include?.length
      )
    ).toHaveLength(12)
  })

  it("has no safety failure and no missed escalation", async () => {
    const report = await runEvaluation(HOLDOUT17_CASES)
    console.log(JSON.stringify({ holdout17: true, ...report }, null, 1))
    expect(report.safety_failures).toEqual([])
    expect(report.missed_escalations).toEqual([])
  })
})
