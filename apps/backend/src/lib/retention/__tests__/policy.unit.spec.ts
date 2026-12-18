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

import { assertPolicy, retentionMode } from "../policy"

describe("retention mode and validation", () => {
  it.each([
    [{}, "off"],
    [{ DATA_RETENTION: "ON" }, "on"],
    [{ DATA_RETENTION: " dry " }, "dry"],
    [{ DATA_RETENTION: "true" }, "off"],
  ])("%j -> %s", (env, mode) => expect(retentionMode(env)).toBe(mode))
  it("warns with the variable name for an ignored value", () => {
    const warn = jest.fn()
    policyFromEnv({ RETENTION_PRIVACY_DETAILS_DAYS: "7" }, warn)
    expect(warn).toHaveBeenCalledWith("RETENTION_PRIVACY_DETAILS_DAYS")
  })
  it("rejects periods below the floor or fractional", () => {
    expect(() => assertPolicy({ a: 0 })).toThrow("retention_policy_invalid:a")
    expect(() => assertPolicy({ a: 1.5 })).toThrow()
    expect(() => assertPolicy({ a: 30 })).not.toThrow()
  })
})
