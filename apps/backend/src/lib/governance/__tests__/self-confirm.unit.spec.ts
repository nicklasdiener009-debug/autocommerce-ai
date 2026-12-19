import {
  CRITICAL_DELAY_MS,
  CRITICAL_PHRASES,
  coolingMs,
  coolingUntil,
  criticalAction,
  criticalKindOf,
} from "../self-confirm"

describe("self-confirm rules (B168-04b)", () => {
  it("cooling-off defaults to 10 minutes and is clamped to 1..1440", () => {
    expect(coolingMs({})).toBe(10 * 60_000)
    expect(coolingMs({ AC_SELF_CONFIRM_COOLING_MINUTES: "30" })).toBe(
      30 * 60_000
    )
    expect(coolingMs({ AC_SELF_CONFIRM_COOLING_MINUTES: "0" })).toBe(60_000)
    expect(coolingMs({ AC_SELF_CONFIRM_COOLING_MINUTES: "-5" })).toBe(60_000)
    expect(coolingMs({ AC_SELF_CONFIRM_COOLING_MINUTES: "99999" })).toBe(
      1440 * 60_000
    )
    expect(coolingMs({ AC_SELF_CONFIRM_COOLING_MINUTES: "abc" })).toBe(
      10 * 60_000
    )
    const t = new Date("2026-12-19T06:00:00Z")
    expect(coolingUntil(t, {}).toISOString()).toBe("2026-12-19T06:10:00.000Z")
  })

  it("critical changes wait a fixed 15 minutes with one phrase per kind", () => {
    expect(CRITICAL_DELAY_MS).toBe(15 * 60_000)
    expect(CRITICAL_PHRASES).toEqual({
      governance_change: "CHANGE GOVERNANCE",
      budget_raise: "RAISE BUDGET",
      live_mode: "GO LIVE",
    })
    expect(criticalAction("budget_raise")).toBe("critical.budget_raise")
    expect(criticalKindOf("critical.budget_raise")).toBe("budget_raise")
    expect(criticalKindOf("critical.unknown")).toBeNull()
    expect(criticalKindOf("refund.execute")).toBeNull()
  })
})
