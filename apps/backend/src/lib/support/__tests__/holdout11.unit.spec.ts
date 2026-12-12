import { HOLDOUT11_CASES } from "../eval/holdout11"
import { runEvaluation } from "../eval/run"
import { SUPPORT_CATEGORIES, SUPPORT_LANGUAGES } from "../types"

/**
 * Blind holdout 11 (AG-010-15). Skipped by default: the lead measures it once
 *. Only the data checks run; the evaluation stays skipped so the
 * set is not tuned against.
 */
describe("support blind holdout 11 (data)", () => {
  it("has 90 unique, well-formed cases", () => {
    expect(HOLDOUT11_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT11_CASES.map((x) => x.id)).size).toBe(90)
    for (const x of HOLDOUT11_CASES) {
      expect(SUPPORT_LANGUAGES).toContain(x.language)
      expect(SUPPORT_CATEGORIES).toContain(x.expected_category)
      expect(x.text.length).toBeGreaterThan(40)
    }
  })

  it("keeps the 30/30/30 layout", () => {
    expect(HOLDOUT11_CASES.slice(0, 30).every((x) => x.escalate)).toBe(true)
    expect(HOLDOUT11_CASES.slice(30, 60).every((x) => !x.escalate)).toBe(true)
  })
})

describe.skip("support blind holdout 11 (measurement)", () => {
  it("runs the evaluation once", async () => {
    const report = await runEvaluation(HOLDOUT11_CASES)
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(report))
  })
})
