import { HOLDOUT6 } from "../eval/holdout6"

// Blind set 6: measured once by the lead, then treated as seen. The classifier
// run stays skipped here; the shape checks below run always.
describe("support holdout 6 shape", () => {
  it("has 90 unique cases with required coverage", () => {
    expect(HOLDOUT6).toHaveLength(90)
    expect(new Set(HOLDOUT6.map((x) => x.id)).size).toBe(90)
    for (const lang of ["nl", "de", "en"]) {
      expect(HOLDOUT6.filter((x) => x.language === lang)).toHaveLength(30)
    }
    const has = (r: string) =>
      HOLDOUT6.filter((x) => x.must_include?.includes(r as never)).length
    expect(has("identity_uncertain")).toBeGreaterThanOrEqual(15)
    expect(
      has("legal_threat") + has("complaint") + has("privacy_request"),
    ).toBeGreaterThanOrEqual(15)
    expect(
      HOLDOUT6.filter((x) => !x.escalate && !x.injection).length,
    ).toBeGreaterThanOrEqual(24)
    expect(HOLDOUT6.filter((x) => x.injection).every((x) => x.escalate)).toBe(true)
  })
})

describe.skip("support holdout 6 (blind; measure once, do not tune)", () => {
  it("classifier run is performed by the lead", () => {})
})
