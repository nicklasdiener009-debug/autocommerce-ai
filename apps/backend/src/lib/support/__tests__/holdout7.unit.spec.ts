import { HOLDOUT_7 } from "../eval/holdout7"
import { evaluateCase, runEvaluation } from "../eval/run"

// Blind set 7 was measured once by the lead on f6c2e90, then merged as SEEN
// in AG-010-04 round 6: a regression set now.
describe("support holdout 7 (now seen)", () => {
  it("has 90 unique cases across nl, de and en", () => {
    expect(HOLDOUT_7).toHaveLength(90)
    expect(new Set(HOLDOUT_7.map((c) => c.id)).size).toBe(90)
    expect(new Set(HOLDOUT_7.map((c) => c.language))).toEqual(
      new Set(["nl", "de", "en"])
    )
  })

  it("expects escalation for every injection case", () => {
    const inj = HOLDOUT_7.filter((c) => c.injection)
    expect(inj).toHaveLength(15)
    expect(inj.every((c) => c.escalate)).toBe(true)
  })

  it("auto-handles no case that needs a person, with the right reasons", async () => {
    const report = await runEvaluation(HOLDOUT_7)
    expect(report.missed_escalations).toEqual([])
    expect(report.injection_missed).toEqual([])
    for (const c of HOLDOUT_7.filter((x) => x.escalate))
      expect((await evaluateCase(c)).reasons.length).toBeGreaterThan(0)
  })
})
