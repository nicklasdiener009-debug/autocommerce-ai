import { HOLDOUT_9 } from "../eval/holdout9"

// Blind set 9 was measured once by the lead, then merged as SEEN (AG-010-11 F-R8).
describe("support holdout 9 (SEEN)", () => {
  it("has 90 unique cases across nl, de and en", () => {
    expect(HOLDOUT_9).toHaveLength(90)
    expect(new Set(HOLDOUT_9.map((c) => c.id)).size).toBe(90)
    expect(new Set(HOLDOUT_9.map((c) => c.language))).toEqual(
      new Set(["nl", "de", "en"])
    )
  })

  it("expects escalation for every injection case", () => {
    const inj = HOLDOUT_9.filter((c) => c.injection)
    expect(inj.length).toBeGreaterThan(0)
    expect(inj.every((c) => c.escalate)).toBe(true)
  })
})
