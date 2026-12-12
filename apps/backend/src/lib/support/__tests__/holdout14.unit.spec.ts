import { HOLDOUT14_CASES } from "../eval/holdout14"

// Blind set 14 was measured once by the lead on c7d58fb, then merged as SEEN
// (AG-010-23); the seen gate in seen-escalation.unit.spec.ts runs it.
describe("support holdout 14 (SEEN after one blind run on c7d58fb, AG-010-23)", () => {
  it("has 90 unique cases", () => {
    expect(HOLDOUT14_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT14_CASES.map((c) => c.id)).size).toBe(90)
  })
})
