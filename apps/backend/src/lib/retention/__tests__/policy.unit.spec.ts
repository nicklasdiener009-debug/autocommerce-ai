import { DAY_MS, DEFAULT_POLICY, cutoff, policyFromEnv } from "../policy"

describe("retention policy", () => {
  it("uses the defaults without configuration", () => {
    expect(policyFromEnv({})).toEqual(DEFAULT_POLICY)
  })
  it("accepts a shorter whole number of days", () => {
    expect(
      policyFromEnv({ RETENTION_CONTACT_EMAIL_DAYS: "90" }).contact_email_days
    ).toBe(90)
  })
  it.each(["0", "5", "29", "-1", "1.5", "abc", "99999"])(
    "ignores %s (below floor, fractional or longer than the default)",
    (v) => {
      expect(
        policyFromEnv({ RETENTION_SUPPORT_INBOUND_DAYS: v })
          .support_inbound_days
      ).toBe(DEFAULT_POLICY.support_inbound_days)
    }
  )
  it("computes the cutoff in whole days", () => {
    const now = new Date("2026-12-12T00:00:00Z")
    expect(cutoff(now, 10).getTime()).toBe(now.getTime() - 10 * DAY_MS)
  })
})
