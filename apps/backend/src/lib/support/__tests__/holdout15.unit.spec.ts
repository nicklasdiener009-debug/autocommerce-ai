import { HOLDOUT15_CASES } from "../eval/holdout15"

// Blind set 15 was measured once by the lead on fa1b7aa, then merged as SEEN
// (AG-010-24); the seen gate in seen-escalation.unit.spec.ts runs it.
describe("support holdout 15 (SEEN after one blind run on fa1b7aa, AG-010-24)", () => {
  it("has 90 unique cases", () => {
    expect(HOLDOUT15_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT15_CASES.map((c) => c.id)).size).toBe(90)
  })
})
