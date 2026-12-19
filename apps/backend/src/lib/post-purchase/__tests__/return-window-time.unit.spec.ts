import fc from "fast-check"
import {
  DEFAULT_RETURN_POLICY,
  evaluateReturn,
  returnWindowEnd,
  type ReturnPolicy,
} from ".."

/** B184-03: the return window runs to the end of the local calendar day. */
const policy = (over: Partial<ReturnPolicy> = {}): ReturnPolicy => ({
  ...DEFAULT_RETURN_POLICY,
  ...over,
})
const reason = DEFAULT_RETURN_POLICY.accepted_reasons[0]
const within = (delivered: string, now: string, tz?: string, days = 14) =>
  evaluateReturn(policy({ window_days: days }), {
    delivered_at: new Date(delivered),
    now: new Date(now),
    reason_code: reason,
    timezone: tz,
  }).reasons.includes("outside_window") === false

describe("return window time boundaries (B184-03)", () => {
  // Amsterdam winter = UTC+1: delivered Mon 1 Dec 2026 10:00 local.
  const D = "2026-12-01T09:00:00Z"
  it.each([
    ["day 13", "2026-12-14T12:00:00Z", true],
    ["day 14 midday", "2026-12-15T12:00:00Z", true],
    ["day 14, last second local", "2026-12-15T22:59:59Z", true],
    ["day 15, local midnight", "2026-12-15T23:00:00Z", false],
    ["day 15 midday", "2026-12-16T12:00:00Z", false],
  ])("winter, %s", (_n, now, ok) => {
    expect(within(D, now)).toBe(ok)
  })

  it("late-evening delivery keeps the whole 14th day (UTC date differs from local)", () => {
    // 23:30 UTC on 1 Dec is 00:30 local on 2 Dec: window ends end of 16 Dec local.
    const d = "2026-12-01T23:30:00Z"
    expect(within(d, "2026-12-16T22:59:59Z")).toBe(true)
    expect(within(d, "2026-12-16T23:00:00Z")).toBe(false)
  })

  it("spring-forward (29 Mar 2026): the 23-hour day does not shorten the window", () => {
    const d = "2026-03-20T09:00:00Z" // 10:00 CET
    // Window ends local midnight starting 4 Apr = 3 Apr 22:00Z (CEST, UTC+2).
    expect(returnWindowEnd(new Date(d), 14).toISOString()).toBe(
      "2026-04-03T22:00:00.000Z"
    )
    expect(within(d, "2026-04-03T21:59:59Z")).toBe(true)
    expect(within(d, "2026-04-03T22:00:00Z")).toBe(false)
  })

  it("late delivery before spring-forward is never shortened below 14 x 24 h (IR-254 M1)", () => {
    const d = "2026-03-19T22:59:00Z" // 23:59 CET, spring-forward 29 Mar inside the window
    expect(returnWindowEnd(new Date(d), 14).toISOString()).toBe(
      "2026-04-02T22:59:00.000Z"
    )
    expect(within(d, "2026-04-02T22:58:59Z")).toBe(true)
    expect(within(d, "2026-04-02T22:59:00Z")).toBe(false)
  })

  it("fall-back (25 Oct 2026): the 25-hour day does not lengthen the window", () => {
    const d = "2026-10-15T08:00:00Z" // 10:00 CEST
    // Ends local midnight starting 30 Oct... 15+14+1 = 30 Oct 00:00 CET = 29 Oct 23:00Z.
    expect(returnWindowEnd(new Date(d), 14).toISOString()).toBe(
      "2026-10-29T23:00:00.000Z"
    )
  })

  it("the buyer-market zone is honoured (Lisbon is an hour behind Amsterdam)", () => {
    const d = "2026-12-01T09:00:00Z"
    expect(within(d, "2026-12-15T23:30:00Z", "Europe/Lisbon")).toBe(true)
    expect(within(d, "2026-12-15T23:30:00Z", "Europe/Amsterdam")).toBe(false)
  })

  it("weekend and holiday: no calendar exceptions, the window is plain calendar days", () => {
    // Delivered Fri 18 Dec; day 14 = Fri 1 Jan (holiday), Sat/Sun inside. No extension, no shortening.
    const d = "2026-12-18T10:00:00Z"
    expect(within(d, "2027-01-01T22:59:59Z")).toBe(true)
    expect(within(d, "2027-01-01T23:00:00Z")).toBe(false)
  })

  it("unknown delivery goes to review", () => {
    const e = evaluateReturn(policy(), {
      delivered_at: null,
      now: new Date(),
      reason_code: reason,
    })
    expect(e.reasons).toContain("delivery_unknown")
  })

  it("properties: the end is a local midnight (or exactly days x 24 h), never under days x 24 h and at most 15 days after delivery, monotone in days", () => {
    const tz = "Europe/Amsterdam"
    fc.assert(
      fc.property(
        fc.date({
          min: new Date("2026-01-01T00:00:00Z"),
          max: new Date("2027-12-31T00:00:00Z"),
          noInvalidDate: true,
        }),
        fc.integer({ min: 0, max: 60 }),
        (at, days) => {
          const end = returnWindowEnd(at, days, tz)
          const h = Number(
            new Intl.DateTimeFormat("en-GB", {
              timeZone: tz,
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
            })
              .format(end)
              .replace(":", "")
          )
          const exactly = end.getTime() === at.getTime() + days * 86_400_000
          if (!exactly) expect(h).toBe(0)
          const gapH = (end.getTime() - at.getTime()) / 3_600_000
          expect(gapH).toBeGreaterThanOrEqual(days * 24)
          expect(gapH).toBeLessThanOrEqual((days + 1) * 24 + 1)
          expect(returnWindowEnd(at, days + 1, tz).getTime()).toBeGreaterThan(
            end.getTime()
          )
          // delivery instant itself is always inside the window
          expect(at.getTime()).toBeLessThan(end.getTime())
        }
      ),
      { numRuns: 300 }
    )
  })
})
