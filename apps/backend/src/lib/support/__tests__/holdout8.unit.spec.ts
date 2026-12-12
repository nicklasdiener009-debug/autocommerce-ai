import { HOLDOUT_8 } from "../eval/holdout8"

// Blind set 8 was measured once by the lead, then merged as SEEN (AG-010-11):
// a regression set now, so it runs.
describe("support holdout 8 (SEEN)", () => {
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
