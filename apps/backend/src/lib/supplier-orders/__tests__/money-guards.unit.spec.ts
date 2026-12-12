import {
  costOverAuthorized,
  costToleranceMinor,
  livePurchase,
} from "../money-guards"

describe("supplier money guards (IR-W2-92)", () => {
  it("tolerance: default 0; malformed, negative, fractional or too large values mean 0", () => {
    expect(costToleranceMinor({})).toBe(0)
    expect(costToleranceMinor({ SUPPLIER_COST_TOLERANCE_MINOR: "" })).toBe(0)
    expect(costToleranceMinor({ SUPPLIER_COST_TOLERANCE_MINOR: "25" })).toBe(25)
    expect(costToleranceMinor({ SUPPLIER_COST_TOLERANCE_MINOR: " 7 " })).toBe(7)
    for (const bad of ["-5", "1.5", "abc", "1e3", "2000000", "Infinity"])
      expect(costToleranceMinor({ SUPPLIER_COST_TOLERANCE_MINOR: bad })).toBe(0)
  })

  it("cost ceiling: above expected + tolerance is over; equal or below is not; no cost is not", () => {
    const so = (confirmed: number | null) => ({
      expected_cost_minor: 1000,
      confirmed_cost_minor: confirmed,
    })
    expect(costOverAuthorized(so(1001), 0)).toBe(true)
    expect(costOverAuthorized(so(1000), 0)).toBe(false)
    expect(costOverAuthorized(so(900), 0)).toBe(false)
    expect(costOverAuthorized(so(1050), 50)).toBe(false)
    expect(costOverAuthorized(so(1051), 50)).toBe(true)
    expect(costOverAuthorized(so(null), 0)).toBe(false)
    // A negative tolerance never loosens below the authorised amount.
    expect(costOverAuthorized(so(1000), -100)).toBe(false)
  })

  it("live purchase: post-submit statuses and claimed/sent attempts are live; pre-purchase, dead and retry-waiting are not", () => {
    const so = (status: string, states: string[] = []) => ({
      id: `so_${status}`,
      status,
      submissions: states.map((state) => ({ state })),
    })
    for (const s of [
      so("submission_pending", ["sent"]),
      so("submission_pending", ["claimed"]),
      so("submission_uncertain", ["uncertain"]),
      so("accepted"),
      so("processing"),
      so("shipped"),
      so("delivered"),
      so("manual_intervention"),
      so("awaiting_approval", ["claimed"]),
    ])
      expect(livePurchase([so("rejected"), s])).toBe(s)
    expect(
      livePurchase([
        so("draft"),
        so("awaiting_approval"),
        so("blocked_by_policy"),
        so("cancelled", ["accepted"]),
        so("rejected", ["rejected"]),
        so("submission_pending", ["not_sent", "rejected"]),
        so("submission_pending"),
      ])
    ).toBeNull()
    expect(livePurchase([])).toBeNull()
  })
})
