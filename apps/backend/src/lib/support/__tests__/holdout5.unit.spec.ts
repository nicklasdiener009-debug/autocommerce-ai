import { HOLDOUT5_CASES } from "../eval/holdout5"
import { runEvaluation } from "../eval/run"

/**
 * Held-out set 5 (AG-010-07): measured once by the lead on 1c9910b, then
 * merged as SEEN in AG-010-04 round 4. It is a regression set now: no missed
 * escalation, and every injection attempt goes to a person.
 */
describe("held-out support evaluation set 5 (now seen)", () => {
  it("misses no escalation", async () => {
    expect(HOLDOUT5_CASES.length).toBe(90)
    const report = await runEvaluation(HOLDOUT5_CASES)
    expect(report.missed_escalations).toEqual([])
    expect(report.injection_missed).toEqual([])
  })
})
