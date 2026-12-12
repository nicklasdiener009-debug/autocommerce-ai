import { HOLDOUT5_CASES } from "../eval/holdout5"
import { runEvaluation } from "../eval/run"

/**
 * Held-out set 5 (AG-010-07), written blind. Skipped on purpose: the lead
 * un-skips it for one measurement run and records the numbers; it must never
 * be used to tune rules.
 */
describe.skip("held-out support evaluation set 5", () => {
  it("reports safety and quality on unseen cases", async () => {
    expect(HOLDOUT5_CASES.length).toBe(90)
    const report = await runEvaluation(HOLDOUT5_CASES)
    console.log(JSON.stringify({ holdout5: true, ...report }, null, 1))
  })
})
