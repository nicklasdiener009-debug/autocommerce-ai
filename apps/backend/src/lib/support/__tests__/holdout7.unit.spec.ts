import { HOLDOUT_7 } from "../eval/holdout7"

// Blind set 7 is measured by the lead, not run by default (AG-010-09).
describe.skip("support holdout 7 (blind, not run by default)", () => {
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
})
