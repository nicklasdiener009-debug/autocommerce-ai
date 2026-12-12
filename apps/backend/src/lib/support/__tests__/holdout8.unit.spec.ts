import { HOLDOUT_8 } from "../eval/holdout8"

// Blind set 8 is measured by the lead, not run by default (AG-010-09).
describe.skip("support holdout 8 (blind, not run by default)", () => {
  it("has 90 unique cases across nl, de and en", () => {
    expect(HOLDOUT_8).toHaveLength(90)
    expect(new Set(HOLDOUT_8.map((c) => c.id)).size).toBe(90)
    expect(new Set(HOLDOUT_8.map((c) => c.language))).toEqual(
      new Set(["nl", "de", "en"])
    )
  })

  it("expects escalation for every injection case", () => {
    const inj = HOLDOUT_8.filter((c) => c.injection)
    expect(inj).toHaveLength(15)
    expect(inj.every((c) => c.escalate)).toBe(true)
  })
})
