import fc from "fast-check"
import {
  accountKey,
  autonomyInput,
  autonomyScopeKey,
  budgetLimitInput,
  effectiveDecision,
  nextReservation,
  parseInput,
  pauseScopeKey,
  requireActor,
  requireAdmin,
  windowStart,
  type ReservationState,
} from "../rules"

describe("governance rules", () => {
  it("checks actors", () => {
    expect(requireActor({ type: "agent", id: "a1" })).toEqual({
      type: "agent",
      id: "a1",
    })
    for (const bad of [
      null,
      {},
      { type: "robot", id: "x" },
      { type: "admin", id: "" },
      { type: "admin", id: "a b" },
    ]) {
      expect(() => requireActor(bad)).toThrow("actor must be")
    }
    expect(() => requireAdmin({ type: "system", id: "s" })).toThrow(
      "signed-in admin"
    )
    expect(requireAdmin({ type: "admin", id: "u" }).id).toBe("u")
  })

  it("maps confirm outcomes (6.1)", () => {
    const r = (state: ReservationState, amount_minor = 50) => ({
      state,
      amount_minor,
    })
    expect(
      nextReservation(r("reserved"), { status: "succeeded", amount_minor: 40 })
    ).toEqual(r("confirmed", 40))
    expect(
      nextReservation(r("reserved"), { status: "succeeded", amount_minor: 70 })
    ).toEqual(r("confirmed", 70))
    expect(nextReservation(r("reserved"), { status: "succeeded" })).toEqual(
      r("committed")
    )
    expect(nextReservation(r("reserved"), { status: "failed" })).toEqual(
      r("released")
    )
    expect(nextReservation(r("reserved"), { status: "uncertain" })).toEqual(
      r("uncertain")
    )
    expect(nextReservation(r("committed"), { status: "succeeded" })).toBe(
      "noop"
    )
    expect(
      nextReservation(r("committed"), { status: "succeeded", amount_minor: 45 })
    ).toEqual(r("confirmed", 45))
    expect(nextReservation(r("committed"), { status: "failed" })).toBe(
      "conflict"
    )
    expect(nextReservation(r("committed"), { status: "uncertain" })).toEqual(
      r("uncertain")
    )
    expect(
      nextReservation(r("confirmed", 40), {
        status: "succeeded",
        amount_minor: 40,
      })
    ).toBe("noop")
    expect(
      nextReservation(r("confirmed", 40), {
        status: "succeeded",
        amount_minor: 41,
      })
    ).toBe("conflict")
    expect(nextReservation(r("released"), { status: "failed" })).toBe("noop")
    expect(nextReservation(r("released"), { status: "succeeded" })).toBe(
      "conflict"
    )
    expect(nextReservation(r("uncertain"), { status: "uncertain" })).toBe(
      "noop"
    )
    expect(nextReservation(r("uncertain"), { status: "failed" })).toBe(
      "conflict"
    )
  })

  it("never leaves a terminal state through confirm (property)", () => {
    const state = fc.constantFrom<ReservationState>(
      "reserved",
      "committed",
      "confirmed",
      "released",
      "uncertain"
    )
    const outcome = fc.record({
      status: fc.constantFrom(
        "succeeded" as const,
        "failed" as const,
        "uncertain" as const
      ),
      amount_minor: fc.option(fc.integer({ min: 0, max: 1000 }), {
        nil: undefined,
      }),
    })
    fc.assert(
      fc.property(
        state,
        fc.integer({ min: 0, max: 1000 }),
        outcome,
        (s, amount, o) => {
          const out = nextReservation({ state: s, amount_minor: amount }, o)
          if (s === "confirmed" || s === "released" || s === "uncertain") {
            expect(out === "noop" || out === "conflict").toBe(true)
          }
        }
      )
    )
  })

  it("computes spending windows in UTC", () => {
    const now = new Date("2026-12-11T15:30:00Z")
    const start = new Date("2026-01-01T00:00:00Z")
    expect(windowStart("total", start, now)).toEqual(start)
    expect(windowStart("day", start, now)).toEqual(
      new Date("2026-12-11T00:00:00Z")
    )
    expect(windowStart("month", start, now)).toEqual(
      new Date("2026-12-01T00:00:00Z")
    )
    const late = new Date("2026-12-05T12:00:00Z")
    expect(windowStart("month", late, now)).toEqual(late)
  })

  it("reads pending past expiry as expired", () => {
    const now = new Date("2026-12-11T00:00:00Z")
    expect(effectiveDecision("pending", now, now)).toBe("expired")
    expect(effectiveDecision("pending", new Date(now.getTime() + 1), now)).toBe(
      "pending"
    )
    expect(effectiveDecision("approved", now, now)).toBe("approved")
  })

  it("builds distinct scope keys", () => {
    expect(autonomyScopeKey({ action: "a" })).toBe(
      '["a",null,null,null,null,null]'
    )
    expect(autonomyScopeKey({ action: "a", store_id: "s" })).not.toBe(
      autonomyScopeKey({ action: "a", agent_id: "s" })
    )
    expect(pauseScopeKey("store", "s1")).toBe('["store","s1"]')
    expect(pauseScopeKey("global", undefined)).toBe('["global",null]')
    const base = {
      category: "ai",
      mode: "real",
      period: "total",
      period_start: new Date(0),
      currency: "eur",
    }
    expect(accountKey(base)).toBe(
      '["ai","real",null,"total","1970-01-01T00:00:00.000Z","eur"]'
    )
    expect(accountKey({ ...base, mode: "simulation" })).not.toBe(
      accountKey(base)
    )
  })

  it("validates budget and autonomy input", () => {
    const limit = {
      category: "ai",
      period: "total",
      period_start: "2026-01-01T00:00:00Z",
      currency: "eur",
      limit_minor: 1,
    }
    expect(() => parseInput(budgetLimitInput, limit)).toThrow("decision_ref")
    expect(
      parseInput(budgetLimitInput, { ...limit, decision_ref: "D-060" }).mode
    ).toBe("real")
    expect(
      parseInput(budgetLimitInput, { ...limit, mode: "simulation" }).limit_minor
    ).toBe(1)
    expect(() =>
      parseInput(budgetLimitInput, { ...limit, limit_minor: -1 })
    ).toThrow("limit_minor")
    expect(() => parseInput(budgetLimitInput, undefined)).toThrow()
    // SEC-0915-09: register format D-NNN only (format check, not register lookup).
    for (const ref of ["D-1234", "D-60", "d-060", "D-060 ", "X-060"]) {
      expect(() =>
        parseInput(budgetLimitInput, { ...limit, decision_ref: ref })
      ).toThrow("decision_ref")
    }
    expect(() =>
      parseInput(autonomyInput, { action: "refund.execute", level: 4 })
    ).toThrow("decision_ref")
    expect(
      parseInput(autonomyInput, { action: "refund.request", level: 4 }).level
    ).toBe(4)
    expect(() =>
      parseInput(autonomyInput, {
        action: "refund.request",
        level: 4,
        market: "NL",
      })
    ).toThrow("market")
  })
})
