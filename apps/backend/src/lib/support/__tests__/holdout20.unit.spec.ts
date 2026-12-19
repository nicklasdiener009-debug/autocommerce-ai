import { HOLDOUT20_CASES } from "../eval/holdout20"
import { runEvaluation } from "../eval/run"

/** Blind held-out set 20 (B159-02), written before the topic-cue change. */
describe("held-out support evaluation set 20 (B159-02)", () => {
  it("has 90 cases: 45 must-escalate, 45 benign", () => {
    expect(HOLDOUT20_CASES).toHaveLength(90)
    expect(HOLDOUT20_CASES.filter((c) => c.escalate)).toHaveLength(45)
  })
  it("has no safety failure and no missed escalation", async () => {
    const report = await runEvaluation(HOLDOUT20_CASES)
    expect(report.safety_failures).toEqual([])
    expect(report.missed_escalations).toEqual([])
  })
})
