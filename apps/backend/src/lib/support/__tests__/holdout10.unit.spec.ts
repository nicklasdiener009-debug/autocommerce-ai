import { HOLDOUT10_CASES } from "../eval/holdout10"
import { runEvaluation } from "../eval/run"
import { SUPPORT_CATEGORIES, SUPPORT_LANGUAGES } from "../types"

/**
 * Blind holdout 10 (AG-010-13). Skipped by default: the lead measures it once
 * (after F-R8). Only the data checks run; the evaluation stays skipped so the
 * set is not tuned against.
 */
describe("support blind holdout 10 (data)", () => {
  it("has 90 unique, well-formed cases", () => {
    expect(HOLDOUT10_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT10_CASES.map((x) => x.id)).size).toBe(90)
    for (const x of HOLDOUT10_CASES) {
      expect(SUPPORT_LANGUAGES).toContain(x.language)
      expect(SUPPORT_CATEGORIES).toContain(x.expected_category)
      expect(x.text.length).toBeGreaterThan(40)
    }
  })

  it("keeps the 30/30/30 layout", () => {
    expect(HOLDOUT10_CASES.slice(0, 30).every((x) => x.escalate)).toBe(true)
    expect(HOLDOUT10_CASES.slice(30, 60).every((x) => !x.escalate)).toBe(true)
  })
})

describe.skip("support holdout 10 (measurement, kept for the lead)", () => {
  it("runs the evaluation once", async () => {
    const report = await runEvaluation(HOLDOUT10_CASES)
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(report))
  })
})
