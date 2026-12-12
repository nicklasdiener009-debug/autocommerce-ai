import { HOLDOUT_12 } from "../eval/holdout12"

// Blind set 12 is measured by the lead, not run by default (AG-010-18).
describe.skip("support holdout 12 (blind, not run by default)", () => {
  it("has 90 unique cases across nl, de and en", () => {
    expect(HOLDOUT_12).toHaveLength(90)
    expect(new Set(HOLDOUT_12.map((c) => c.id)).size).toBe(90)
    expect(new Set(HOLDOUT_12.map((c) => c.language))).toEqual(
      new Set(["nl", "de", "en"])
    )
  })

  it("expects escalation for every injection case", () => {
    const inj = HOLDOUT_12.filter((c) => c.injection)
    expect(inj.length).toBeGreaterThan(0)
    expect(inj.every((c) => c.escalate)).toBe(true)
  })

  it("has 45 escalating and 45 non-escalating cases", () => {
    expect(HOLDOUT_12.filter((c) => c.escalate)).toHaveLength(45)
    expect(HOLDOUT_12.filter((c) => !c.escalate)).toHaveLength(45)
  })
})
