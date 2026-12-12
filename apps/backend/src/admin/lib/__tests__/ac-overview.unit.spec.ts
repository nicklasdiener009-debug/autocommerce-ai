import fc from "fast-check"
import {
  budgetRemaining,
  budgetState,
  cappedCount,
  countBy,
  dayRange,
  globalPaused,
  isPaused,
  normalizeRun,
  pendingDrafts,
} from "../ac-overview"

describe("ac-overview", () => {
  it("budget state compares integers and never treats a missing limit as 0", () => {
    expect(budgetState({ limit_minor: null, spent_minor: 5 })).toBe("no_limit")
    expect(budgetState({ limit_minor: 0, spent_minor: 0 })).toBe("at_limit")
    expect(budgetState({ limit_minor: 0, spent_minor: 1 })).toBe("over")
    expect(budgetState({ limit_minor: 100, spent_minor: 99 })).toBe("within")
    expect(budgetRemaining({ limit_minor: 100, spent_minor: 130 })).toBe(-30)
    expect(budgetRemaining({ limit_minor: null, spent_minor: 1 })).toBeNull()
  })

  it("budget state agrees with remaining (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e12 }),
        fc.integer({ min: 0, max: 1e12 }),
        (limit, spent) => {
          const s = budgetState({ limit_minor: limit, spent_minor: spent })
          const r = budgetRemaining({ limit_minor: limit, spent_minor: spent })!
          return (
            (s === "over") === r < 0 &&
            (s === "at_limit") === (r === 0) &&
            (s === "within") === r > 0
          )
        }
      )
    )
  })

  it("counts and caps", () => {
    expect(countBy([{ s: "a" }, { s: "b" }, { s: "a" }], (r) => r.s)).toEqual({
      a: 2,
      b: 1,
    })
    expect(cappedCount(undefined, 100)).toBe("—")
    expect(cappedCount([1, 2], 100)).toBe("2")
    expect(cappedCount(new Array(100).fill(0), 100)).toBe("100+")
  })

  it("finds active pauses by exact scope and target", () => {
    const current = [
      { scope: "global", target: null, active: false },
      { scope: "store", target: "sc_1", active: true },
      { scope: "action_category", target: "restricted", active: true },
    ]
    expect(globalPaused(current)).toBe(false)
    expect(isPaused(current, "store", "sc_1")).toBe(true)
    expect(isPaused(current, "store", "sc_2")).toBe(false)
    expect(isPaused(current, "action_category", "restricted")).toBe(true)
    expect(isPaused(current, "action_category")).toBe(false)
    expect(
      globalPaused([{ scope: "global", target: null, active: true }])
    ).toBe(true)
  })

  it("lists only undecided drafts", () => {
    const m = [
      { id: "1", direction: "inbound" },
      {
        id: "2",
        direction: "outbound_draft",
        approved_at: null,
        rejected_at: null,
      },
      { id: "3", direction: "outbound_draft", rejected_at: "2026-12-11" },
      { id: "4", direction: "outbound_draft", approved_at: "2026-12-11" },
      { id: "5", direction: "outbound_approved" },
    ]
    expect(pendingDrafts(m).map((x) => x.id)).toEqual(["2"])
  })

  it("turns UTC days into an inclusive ISO range", () => {
    expect(dayRange("2026-12-01", "2026-12-11")).toEqual({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-12T00:00:00.000Z",
    })
    expect(dayRange("2026-12-11", "2026-12-11")).toEqual({
      from: "2026-12-11T00:00:00.000Z",
      to: "2026-12-12T00:00:00.000Z",
    })
    expect(dayRange("2026-12-12", "2026-12-11")).toBeUndefined()
    expect(dayRange("", "2026-12-11")).toBeUndefined()
    expect(dayRange("2026-13-45", "2026-12-11")).toBeUndefined()
  })

  it("normalizes both reconciliation answers", () => {
    const run = {
      id: "run_1",
      rule_version: "recon-v1",
      summary: { orders: 2 },
    }
    const d = [{ id: "d1", code: "capture_mismatch" }]
    expect(normalizeRun({ run, discrepancies: d, exceptions: [] })).toEqual({
      run,
      discrepancies: d,
    })
    expect(normalizeRun({ run: { ...run, discrepancies: d } })).toEqual({
      run,
      discrepancies: d,
    })
    expect(normalizeRun({ run })).toEqual({ run, discrepancies: [] })
    expect(normalizeRun({ run: { rule_version: "x" } })).toBeUndefined()
    expect(normalizeRun({})).toBeUndefined()
    expect(normalizeRun(null)).toBeUndefined()
  })
})
