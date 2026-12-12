import {
  REPORT_MAX_ITEMS,
  buildReport,
  periodFor,
  previousPeriod,
} from "../report"
import { RULES_VERSION } from "../rules"
import { NOW, STORE, stateWith } from "./fixtures"

describe("reports (6.8)", () => {
  it("computes UTC day and ISO week periods", () => {
    expect(periodFor("daily", NOW)).toEqual({
      start: new Date("2026-12-11T00:00:00.000Z"),
      end: new Date("2026-12-12T00:00:00.000Z"),
    })
    // 2026-12-11 is a Friday; the week starts Monday 2026-12-07.
    expect(periodFor("weekly", NOW)).toEqual({
      start: new Date("2026-12-07T00:00:00.000Z"),
      end: new Date("2026-12-14T00:00:00.000Z"),
    })
    expect(
      periodFor("weekly", new Date("2026-12-13T23:59:59Z")).start.toISOString()
    ).toBe("2026-12-07T00:00:00.000Z")
    expect(previousPeriod("daily", NOW).start.toISOString()).toBe(
      "2026-12-10T00:00:00.000Z"
    )
    expect(previousPeriod("weekly", NOW).start.toISOString()).toBe(
      "2026-11-30T00:00:00.000Z"
    )
  })

  it("labels every value: actual state, estimated impacts, actual, pending or unknown outcomes", () => {
    const decision = (id: string, outcome: Record<string, unknown> | null) => ({
      id,
      agent_id: "support_triage",
      trigger: "objective_miss:support.open_cases",
      objective_version: "default-v1",
      execution_status: "recorded",
      expected_impact: {
        label: "estimated",
        metric: "support.open_cases",
        direction: "decrease",
        target: 25,
        baseline: 40,
      },
      outcome,
      created_at: NOW,
    })
    const body = buildReport({
      kind: "daily",
      store_id: STORE,
      period: periodFor("daily", NOW),
      generated_at: NOW,
      state: stateWith(),
      decisions: [
        decision("d1", null),
        decision("d2", {
          label: "actual",
          observed: 10,
          met: true,
          observed_at: "x",
        }),
        decision("d3", { label: "unknown", reason: "source_timeout" }),
        decision("d4", { label: "unknown" }),
      ],
      decisions_total: 4,
      cycles: [
        { status: "completed", kind: "manual" },
        { status: "paused", kind: "scheduled" },
      ],
      proposals_pending: 1,
    })
    expect(body.rules_version).toBe(RULES_VERSION)
    expect(
      body.state.sources.find((s) => s.source === "campaigns")
    ).toMatchObject({
      status: "unavailable",
      label: "unknown",
      reason: "source_not_installed",
    })
    expect(
      body.state.sources.find((s) => s.source === "orders")
    ).not.toHaveProperty("reason")
    expect(
      body.actual_vs_estimated.map((r) => [r.estimated.label, r.actual.label])
    ).toEqual([
      ["estimated", "pending"],
      ["estimated", "actual"],
      ["estimated", "unknown"],
      ["estimated", "unknown"],
    ])
    expect(body.actual_vs_estimated[3].actual).toEqual({
      label: "unknown",
      reason: "unknown",
    })
    expect(body.decisions).toMatchObject({
      total: 4,
      listed: 4,
      truncated: false,
      by_agent: { support_triage: 4 },
    })
    expect(body.cycles).toEqual({
      total: 2,
      by_status: { completed: 1, paused: 1 },
      by_kind: { manual: 1, scheduled: 1 },
    })
    expect(body.learning).toEqual({ proposals_pending: 1 })
  })

  it("truncates the listed decisions", () => {
    const many = Array.from({ length: REPORT_MAX_ITEMS + 5 }, (_, i) => ({
      id: `d${i}`,
      agent_id: "a",
      trigger: "t",
      objective_version: "v",
      execution_status: "recorded",
      expected_impact: {},
      outcome: null,
      created_at: NOW,
    }))
    const body = buildReport({
      kind: "weekly",
      store_id: STORE,
      period: periodFor("weekly", NOW),
      generated_at: NOW,
      state: stateWith(),
      decisions: many,
      decisions_total: 80,
      cycles: [],
      proposals_pending: 0,
    })
    expect(body.decisions).toMatchObject({
      total: 80,
      listed: REPORT_MAX_ITEMS,
      truncated: true,
    })
  })
})
