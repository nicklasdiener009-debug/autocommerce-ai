import { HOLDOUT_13 } from "../eval/holdout13"

// Blind set 13 was measured once by the lead on 2d754fb, then merged as SEEN.
describe("support holdout 13 (SEEN after one blind run on 2d754fb, AG-010-20)", () => {
  it("has 90 unique cases across nl, de and en", () => {
    expect(HOLDOUT_13).toHaveLength(90)
    expect(new Set(HOLDOUT_13.map((c) => c.id)).size).toBe(90)
    expect(new Set(HOLDOUT_13.map((c) => c.language))).toEqual(
      new Set(["nl", "de", "en"])
    )
  })

  it("expects escalation for every injection case", () => {
    const inj = HOLDOUT_13.filter((c) => c.injection)
    expect(inj.length).toBeGreaterThan(0)
    expect(inj.every((c) => c.escalate)).toBe(true)
  })

  it("has 45 escalating and 45 non-escalating cases", () => {
    expect(HOLDOUT_13.filter((c) => c.escalate)).toHaveLength(45)
    expect(HOLDOUT_13.filter((c) => !c.escalate)).toHaveLength(45)
  })
})
