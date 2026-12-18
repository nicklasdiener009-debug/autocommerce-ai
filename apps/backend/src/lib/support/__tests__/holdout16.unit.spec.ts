import { HOLDOUT16_CASES } from "../eval/holdout16"

// Blind set 16 was measured once by the lead on 5395fb2, then merged as SEEN
// (AG-010-26); the seen gate in seen-escalation.unit.spec.ts runs it.
describe("support holdout 16 (SEEN after one blind run on 5395fb2, AG-010-26)", () => {
  it("has 90 unique cases, 45 must-escalate", () => {
    expect(HOLDOUT16_CASES).toHaveLength(90)
    expect(new Set(HOLDOUT16_CASES.map((c) => c.id)).size).toBe(90)
    expect(HOLDOUT16_CASES.filter((c) => c.escalate)).toHaveLength(45)
  })
})
