import { HOLDOUT11_CASES } from "../eval/holdout11"
import { SUPPORT_CATEGORIES, SUPPORT_LANGUAGES } from "../types"

/**
 * Holdout 11 (AG-010-15): measured blind once by the lead on bd84b99
 * (5 auto-handled misses, 5 wrong reasons), now SEEN (AG-010-16 round 3).
 * The escalation gate runs in seen-escalation.unit.spec.ts.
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
