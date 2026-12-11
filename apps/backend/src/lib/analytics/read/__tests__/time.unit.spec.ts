import {
  dayOf,
  dayStart,
  daysBetween,
  isDay,
  nextDay,
  periodRange,
} from "../time"

describe("Amsterdam calendar days", () => {
  it("starts a summer day at 22:00 UTC and a winter day at 23:00 UTC", () => {
    expect(dayStart("2026-07-01").toISOString()).toBe(
      "2026-06-30T22:00:00.000Z"
    )
    expect(dayStart("2026-12-01").toISOString()).toBe(
      "2026-11-30T23:00:00.000Z"
    )
  })
  it("handles the DST change days", () => {
    // 2026-03-29 and 2026-10-25 are the switch days.
    expect(dayStart("2026-03-29").toISOString()).toBe(
      "2026-03-28T23:00:00.000Z"
    )
    expect(dayStart("2026-03-30").toISOString()).toBe(
      "2026-03-29T22:00:00.000Z"
    )
    expect(dayStart("2026-10-25").toISOString()).toBe(
      "2026-10-24T22:00:00.000Z"
    )
    expect(dayStart("2026-10-26").toISOString()).toBe(
      "2026-10-25T23:00:00.000Z"
    )
  })
  it("gives the local day of an instant", () => {
    expect(dayOf("2026-09-30T22:30:00Z")).toBe("2026-10-01")
    expect(dayOf("2026-09-30T21:59:59Z")).toBe("2026-09-30")
    expect(dayOf(new Date("2026-12-31T23:00:00Z"))).toBe("2027-01-01")
  })
  it("makes a half-open period", () => {
    expect(periodRange("2026-10-01", "2026-10-31")).toEqual({
      start: new Date("2026-09-30T22:00:00.000Z"),
      end: new Date("2026-10-31T23:00:00.000Z"),
    })
    expect(nextDay("2026-12-31")).toBe("2027-01-01")
    expect(daysBetween("2026-10-01", "2026-10-31")).toBe(31)
    expect(daysBetween("2026-01-01", "2026-12-31")).toBe(365)
  })
  it("accepts only real dates", () => {
    expect(isDay("2026-02-28")).toBe(true)
    for (const bad of ["2026-02-29", "2026-13-01", "2026-1-01", "x", 5, null])
      expect(isDay(bad)).toBe(false)
    expect(() => dayStart("2026-02-30")).toThrow()
    expect(() => nextDay("nope")).toThrow()
    expect(() => dayOf("nope")).toThrow()
  })
})
