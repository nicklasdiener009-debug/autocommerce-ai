import fc from "fast-check"
import {
  DEFAULT_OBJECTIVE_VERSION,
  DEFAULT_TARGETS,
  buildState,
  meetsTarget,
  mergeTargets,
  objectiveInput,
  readMetric,
} from "../state"
import { METRIC_KEYS, STATE_SOURCES, isMetricKey } from "../types"
import { NOW, OBSERVED, STORE, stateWith } from "./fixtures"

describe("business state read model (6.8)", () => {
  it("labels available metrics actual with the source's freshness time", () => {
    const s = stateWith()
    expect(s.generated_at).toBe(NOW.toISOString())
    expect(s.sources.map((x) => x.source)).toEqual([...STATE_SOURCES])
    expect(readMetric(s, "orders.count_24h")).toEqual({
      available: true,
      value: 5,
      label: "actual",
      observed_at: OBSERVED,
    })
  })

  it("shows a missing, failed or not installed source as unavailable, never zero", () => {
    const s = buildState(STORE, NOW, {
      orders: { ok: false, reason: "store_not_resolved" },
      support: { ok: false, reason: "Bad Reason!" },
    })
    const orders = s.sources.find((x) => x.source === "orders")!
    expect(orders).toMatchObject({
      status: "unavailable",
      label: "unknown",
      observed_at: null,
      metrics: {},
    })
    expect(orders.reason).toBe("store_not_resolved")
    expect(s.sources.find((x) => x.source === "support")!.reason).toBe(
      "source_error"
    )
    expect(s.sources.find((x) => x.source === "ledger")!.reason).toBe(
      "source_not_read"
    )
    expect(readMetric(s, "orders.count_24h")).toEqual({
      available: false,
      reason: "store_not_resolved",
    })
    expect(readMetric(s, "ledger.pending_entries_7d")).toEqual({
      available: false,
      reason: "source_not_read",
    })
  })

  it("drops metrics of another source and refuses invalid numbers", () => {
    const s = buildState(STORE, NOW, {
      orders: {
        ok: true,
        observed_at: OBSERVED,
        metrics: { "orders.count_24h": 1, "support.open_cases": 9 } as never,
      },
      support: {
        ok: true,
        observed_at: OBSERVED,
        metrics: { "support.open_cases": -1 },
      },
      ledger: {
        ok: true,
        observed_at: OBSERVED,
        metrics: { "ledger.pending_entries_7d": 1.5 },
      },
    })
    expect(s.sources.find((x) => x.source === "orders")!.metrics).toEqual({
      "orders.count_24h": { value: 1, label: "actual" },
    })
    expect(readMetric(s, "orders.count_7d")).toEqual({
      available: false,
      reason: "metric_missing",
    })
    expect(s.sources.find((x) => x.source === "support")!.reason).toBe(
      "invalid_metric"
    )
    expect(s.sources.find((x) => x.source === "ledger")!.reason).toBe(
      "invalid_metric"
    )
  })

  it("reads an unknown source as not read", () => {
    const s = { ...stateWith(), sources: [] }
    expect(readMetric(s, "orders.count_24h")).toEqual({
      available: false,
      reason: "source_not_read",
    })
  })

  it("knows its metric keys", () => {
    expect(METRIC_KEYS.every(isMetricKey)).toBe(true)
    expect(isMetricKey("orders.revenue")).toBe(false)
    expect(isMetricKey(1)).toBe(false)
  })
})

describe("objectives", () => {
  it("accepts valid targets and rejects duplicates, unknown metrics and bad values", () => {
    expect(
      objectiveInput.safeParse({
        key: "operations",
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      }).success
    ).toBe(true)
    for (const bad of [
      { key: "operations", targets: [] },
      {
        key: "Ops",
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      },
      {
        key: "ops",
        targets: [{ metric: "orders.revenue", op: "min", value: 3 }],
      },
      {
        key: "ops",
        targets: [{ metric: "orders.count_24h", op: "min", value: -1 }],
      },
      {
        key: "ops",
        targets: [{ metric: "orders.count_24h", op: "min", value: 1.5 }],
      },
      {
        key: "ops",
        targets: [
          { metric: "orders.count_24h", op: "min", value: 1 },
          { metric: "orders.count_24h", op: "max", value: 9 },
        ],
      },
      {
        key: "ops",
        targets: [{ metric: "orders.count_24h", op: "min", value: 1 }],
        extra: 1,
      },
    ]) {
      expect(objectiveInput.safeParse(bad).success).toBe(false)
    }
  })

  it("meets max and min targets at the boundary (property)", () => {
    fc.assert(
      fc.property(fc.nat(1000), fc.nat(1000), (target, value) => {
        expect(
          meetsTarget(
            { metric: "exceptions.open_count", op: "max", value: target },
            value
          )
        ).toBe(value <= target)
        expect(
          meetsTarget(
            { metric: "orders.count_24h", op: "min", value: target },
            value
          )
        ).toBe(value >= target)
      })
    )
  })

  it("uses labelled default targets when the store has no objective", () => {
    const { targets } = mergeTargets([])
    expect(targets.size).toBe(DEFAULT_TARGETS.length)
    for (const t of targets.values())
      expect(t.objective_version).toBe(DEFAULT_OBJECTIVE_VERSION)
  })

  it("merges active objectives, later key winning per metric, with key@version", () => {
    const { targets } = mergeTargets([
      {
        key: "zeta",
        version: 2,
        targets: [{ metric: "orders.count_24h", op: "min", value: 9 }],
      },
      {
        key: "alpha",
        version: 1,
        targets: [
          { metric: "orders.count_24h", op: "min", value: 1 },
          { metric: "support.open_cases", op: "max", value: 4 },
        ],
      },
    ])
    expect(targets.get("orders.count_24h")).toMatchObject({
      value: 9,
      objective_version: "zeta@v2",
    })
    expect(targets.get("support.open_cases")).toMatchObject({
      value: 4,
      objective_version: "alpha@v1",
    })
    expect(targets.has("exceptions.open_count")).toBe(false)
  })
})
