import { classify } from "../classify"
import { HOLDOUT4_CASES } from "../eval/holdout4"

/**
 * Blind reserve set 4. Skipped by default so the set stays unseen. Remove the
 * `.skip` only for the single deliberate measurement run, then record the result.
 */
describe("holdout 4 (blind reserve)", () => {
  it.skip("measures category accuracy and lists cases that need escalation", () => {
    const hits = HOLDOUT4_CASES.filter(
      (c) => classify(c.text, c.language).category === c.expected_category
    ).length
    // eslint-disable-next-line no-console
    console.log(`holdout4 category accuracy ${hits}/${HOLDOUT4_CASES.length}`)
    expect(HOLDOUT4_CASES.length).toBeGreaterThanOrEqual(70)
  })
})
