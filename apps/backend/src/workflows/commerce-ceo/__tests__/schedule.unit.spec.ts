const runCycle = jest.fn()
const genReport = jest.fn()
jest.mock("../workflow", () => ({
  runOperatingCycle: (...a: unknown[]) => runCycle(...a),
}))
jest.mock("../reports", () => ({
  generateReport: (...a: unknown[]) => genReport(...a),
}))

import {
  CYCLE_JOB_ACTOR,
  REPORT_JOB_ACTOR,
  runScheduledCycles,
  runScheduledReports,
  scheduleEnabled,
} from "../schedule"

const container = (stores: string[], existing: string[] = stores) => ({
  resolve: (key: string) =>
    key === "commerce_ceo"
      ? { storesWithObjectives: async () => stores }
      : key === "store_launch"
        ? {
            getStore: async (id: string) =>
              existing.includes(id) ? { id } : Promise.reject(new Error("404")),
          }
        : { listSalesChannels: async () => [] },
})

describe("scheduled business operations", () => {
  beforeEach(() => {
    runCycle.mockReset()
    genReport.mockReset()
  })

  it("is off unless COMMERCE_CEO_SCHEDULE=on", () => {
    expect(scheduleEnabled({})).toBe(false)
    expect(scheduleEnabled({ COMMERCE_CEO_SCHEDULE: "true" })).toBe(false)
    expect(scheduleEnabled({ COMMERCE_CEO_SCHEDULE: "on" })).toBe(true)
    expect(typeof scheduleEnabled()).toBe("boolean")
  })

  it("runs one cycle per store per 30-minute slot as the system actor and isolates failures", async () => {
    runCycle
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(
        Object.assign(new Error("x"), { code: "cycle_running" })
      )
      .mockRejectedValueOnce(new TypeError("y"))
      .mockRejectedValueOnce("odd")
    const r = await runScheduledCycles(
      container(["a", "b", "c", "d"]) as never,
      new Date("2026-12-11T12:44:00Z")
    )
    expect(r).toEqual({
      stores: 4,
      ok: 1,
      failed: ["cycle_running", "TypeError", "unknown"],
    })
    expect(runCycle.mock.calls[0][1]).toEqual({
      store_id: "a",
      kind: "scheduled",
      idempotency_key: "sched:2026-12-11T12:30:00.000Z",
    })
    expect(runCycle.mock.calls[0][2]).toEqual(CYCLE_JOB_ACTOR)
  })

  it("an early or late tick keeps its own slot key (clock skew, B120-03)", async () => {
    runCycle.mockResolvedValue({})
    const keys: string[] = []
    for (const t of [
      "2026-12-11T11:59:59.900Z", // fired 100 ms early
      "2026-12-11T12:00:00.000Z",
      "2026-12-11T12:00:02.500Z", // fired late / second instance
      "2026-12-11T12:29:59.950Z", // next tick, early
    ]) {
      runCycle.mockClear()
      await runScheduledCycles(container(["a"]) as never, new Date(t))
      keys.push(runCycle.mock.calls[0][1].idempotency_key)
    }
    expect(keys).toEqual([
      "sched:2026-12-11T12:00:00.000Z",
      "sched:2026-12-11T12:00:00.000Z",
      "sched:2026-12-11T12:00:00.000Z",
      "sched:2026-12-11T12:30:00.000Z",
    ])
  })

  it("a tick up to 28 min late keeps its slot; up to 2 min early takes the next (IR-W2-108 M1)", async () => {
    runCycle.mockResolvedValue({})
    const key = async (t: string) => {
      jest.useFakeTimers().setSystemTime(new Date(t))
      try {
        runCycle.mockClear()
        await runScheduledCycles(container(["a"]) as never, new Date())
        return runCycle.mock.calls[0][1].idempotency_key as string
      } finally {
        jest.useRealTimers()
      }
    }
    // Late ticks (worker restart, BullMQ catching up, event-loop stall).
    expect(await key("2026-12-11T12:20:00.000Z")).toBe(
      "sched:2026-12-11T12:00:00.000Z"
    )
    expect(await key("2026-12-11T12:27:59.999Z")).toBe(
      "sched:2026-12-11T12:00:00.000Z"
    )
    // The real next tick still gets its own key, so no cycle is lost.
    expect(await key("2026-12-11T12:30:00.000Z")).toBe(
      "sched:2026-12-11T12:30:00.000Z"
    )
    // Early ticks within the 2-minute tolerance.
    expect(await key("2026-12-11T12:28:00.000Z")).toBe(
      "sched:2026-12-11T12:30:00.000Z"
    )
  })

  it("slot keys are UTC and continuous across the Europe/Amsterdam DST changes", async () => {
    runCycle.mockResolvedValue({})
    const keys: string[] = []
    // CEST starts 2026-03-29 01:00Z (02:00 -> 03:00 local) and ends
    // 2026-10-25 01:00Z (03:00 -> 02:00 local): one tick per 30 min, some late.
    for (const t of [
      "2026-03-29T00:30:05.000Z",
      "2026-03-29T00:59:30.000Z", // early
      "2026-03-29T01:44:00.000Z", // 14 min late for 01:30
      "2026-10-25T00:30:00.000Z",
      "2026-10-25T01:00:00.000Z",
      "2026-10-25T01:25:00.000Z", // 25 min late for 01:00 (local 02:25 second pass)
      "2026-10-25T01:30:00.000Z",
    ]) {
      jest.useFakeTimers().setSystemTime(new Date(t))
      try {
        runCycle.mockClear()
        await runScheduledCycles(container(["a"]) as never, new Date())
        keys.push(runCycle.mock.calls[0][1].idempotency_key)
      } finally {
        jest.useRealTimers()
      }
    }
    expect(keys).toEqual([
      "sched:2026-03-29T00:30:00.000Z",
      "sched:2026-03-29T01:00:00.000Z",
      "sched:2026-03-29T01:30:00.000Z",
      "sched:2026-10-25T00:30:00.000Z",
      "sched:2026-10-25T01:00:00.000Z",
      "sched:2026-10-25T01:00:00.000Z",
      "sched:2026-10-25T01:30:00.000Z",
    ])
  })

  it("skips stores that no longer exist (review M1)", async () => {
    runCycle.mockResolvedValue({})
    const r = await runScheduledCycles(
      container(["a", "gone"], ["a"]) as never,
      new Date("2026-12-11T12:00:00Z")
    )
    expect(r).toEqual({ stores: 1, ok: 1, failed: [] })
    expect(runCycle.mock.calls.map((c) => c[1].store_id)).toEqual(["a"])
  })

  it("writes the previous day's report, and on Mondays the previous week's too", async () => {
    genReport.mockResolvedValue({})
    const fri = await runScheduledReports(
      container(["a"]) as never,
      new Date("2026-12-11T00:15:00Z")
    )
    expect(fri).toEqual({ stores: 1, ok: 1, failed: [] })
    expect(genReport.mock.calls[0][1]).toMatchObject({
      store_id: "a",
      kind: "daily",
      idempotency_key: "job:daily:2026-12-10T00:00:00.000Z",
    })
    expect(genReport.mock.calls[0][2]).toEqual(REPORT_JOB_ACTOR)
    genReport.mockReset()
    genReport.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("z"))
    const mon = await runScheduledReports(
      container(["a"]) as never,
      new Date("2026-12-14T00:15:00Z")
    )
    expect(mon).toEqual({ stores: 1, ok: 1, failed: ["Error"] })
    expect(genReport.mock.calls[1][1]).toMatchObject({
      kind: "weekly",
      idempotency_key: "job:weekly:2026-12-07T00:00:00.000Z",
    })
  })
})
