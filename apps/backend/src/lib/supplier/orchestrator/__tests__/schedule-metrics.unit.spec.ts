import fc from "fast-check"
import { ConnectorError } from "../../contract"
import { computeMetrics } from "../metrics"
import {
  MAX_BACKOFF_FACTOR,
  MAX_INTERVAL_MINUTES,
  backoffFactor,
  cleanupAbandoned,
  effectiveInterval,
  isDue,
  schedulable,
  schedulerTick,
  selectDue,
  type Candidate,
} from "../schedule"
import {
  consecutiveFailures,
  decideStatus,
  emptyCounts,
  healthFrom,
} from "../status"
import { rowToRun, type StoredRun } from "../store"
import { executeRun } from "../run"
import { harness, rec, supplierConfig } from "./fakes"

const NOW = new Date("2026-11-27T12:00:00.000Z")
const minsAgo = (m: number) => new Date(NOW.getTime() - m * 60000)
const cand = (over: Partial<Candidate> = {}): Candidate => ({
  supplier_id: "s1",
  domain: "stock",
  kind: "stock_only",
  every_minutes: 15,
  last_attempt_at: null,
  failures: 0,
  running: false,
  ...over,
})

describe("backoff", () => {
  it("doubles per failure, capped at ×16 and 7 days", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(backoffFactor)).toEqual([
      1, 2, 4, 8, 16, 16, 16,
    ])
    expect(effectiveInterval(15, 3)).toBe(120)
    expect(effectiveInterval(10080, 2)).toBe(MAX_INTERVAL_MINUTES)
  })

  it("property: interval is monotone in failures and bounded", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 15, max: 10080 }),
        fc.nat(40),
        (every, f) => {
          const a = effectiveInterval(every, f)
          const b = effectiveInterval(every, f + 1)
          return (
            a <= b &&
            a >= Math.min(every, MAX_INTERVAL_MINUTES) &&
            b <= Math.min(every * MAX_BACKOFF_FACTOR, MAX_INTERVAL_MINUTES)
          )
        }
      )
    )
  })
})

describe("due selection", () => {
  it("is due when never attempted or the backed-off interval passed, never while running", () => {
    expect(isDue(cand(), NOW)).toBe(true)
    expect(isDue(cand({ last_attempt_at: minsAgo(14) }), NOW)).toBe(false)
    expect(isDue(cand({ last_attempt_at: minsAgo(15) }), NOW)).toBe(true)
    expect(
      isDue(cand({ last_attempt_at: minsAgo(20), failures: 1 }), NOW)
    ).toBe(false)
    expect(
      isDue(cand({ last_attempt_at: minsAgo(30), failures: 1 }), NOW)
    ).toBe(true)
    expect(isDue(cand({ running: true }), NOW)).toBe(false)
  })

  it("starts at most 2 per tick, most overdue first, deterministic", () => {
    const cs = [
      cand({ supplier_id: "a", last_attempt_at: minsAgo(16) }),
      cand({ supplier_id: "b", last_attempt_at: minsAgo(100) }),
      cand({ supplier_id: "c" }),
      cand({ supplier_id: "d", last_attempt_at: minsAgo(5) }),
    ]
    expect(selectDue(cs, NOW).map((c) => c.supplier_id)).toEqual(["c", "b"])
  })

  it("property: never more than max, all selected are due", () => {
    const arb = fc.array(
      fc.record({
        supplier_id: fc.constantFrom("a", "b", "c"),
        every: fc.integer({ min: 15, max: 600 }),
        ago: fc.option(fc.integer({ min: 0, max: 20000 }), { nil: null }),
        failures: fc.nat(6),
        running: fc.boolean(),
      }),
      { maxLength: 20 }
    )
    fc.assert(
      fc.property(arb, fc.integer({ min: 0, max: 4 }), (xs, max) => {
        const cs = xs.map((x) =>
          cand({
            supplier_id: x.supplier_id,
            every_minutes: x.every,
            last_attempt_at: x.ago === null ? null : minsAgo(x.ago),
            failures: x.failures,
            running: x.running,
          })
        )
        const sel = selectDue(cs, NOW, max)
        return sel.length <= max && sel.every((c) => isDue(c, NOW))
      })
    )
  })

  it("schedules only active/failing suppliers with a schedule, capability and non-upload feed", () => {
    const s = supplierConfig()
    expect(schedulable(s, "stock")).toBe(true)
    expect(schedulable(s, "cost")).toBe(false) // no schedule
    for (const status of ["paused", "configured", "disabled"] as const)
      expect(schedulable({ ...s, status }, "stock")).toBe(false)
    expect(schedulable({ ...s, status: "failing" }, "stock")).toBe(true)
    expect(schedulable({ ...s, feed: { kind: "upload" } }, "stock")).toBe(false)
    expect(
      schedulable(
        { ...s, capabilities: { ...s.capabilities, stock: false } },
        "stock"
      )
    ).toBe(false)
    const cat = {
      ...s,
      schedule: {
        catalogue: { every_minutes: 60 },
        cost: { every_minutes: 60 },
      },
    }
    expect(schedulable(cat, "catalogue")).toBe(true)
    expect(
      schedulable(
        { ...cat, capabilities: { ...s.capabilities, prices: false } },
        "cost"
      )
    ).toBe(false)
  })
})

describe("scheduler tick", () => {
  it("starts due runs, skips paused suppliers, then backs off after failures", async () => {
    const h = harness(supplierConfig(), {
      stock: { pages: [[rec(1, { id: "A", qty: 1, at: "t1" })]] },
    })
    h.registry.suppliers.set(
      "paused-one",
      supplierConfig({ id: "paused-one", status: "paused" })
    )
    const t1 = await schedulerTick(h.deps)
    expect(t1.started).toEqual([
      expect.objectContaining({
        supplier_id: "acme-test",
        domain: "stock",
        status: "succeeded",
      }),
    ])
    expect(h.store.runs.every((r) => r.trigger === "scheduled")).toBe(true)
    // Not due again 1 minute later.
    expect((await schedulerTick(h.deps)).started).toHaveLength(0)
    h.clock.t += 16 * 60000
    h.connector.feeds.stock!.failAt = {
      at: 0,
      error: new ConnectorError("unavailable", "x"),
    }
    expect((await schedulerTick(h.deps)).started[0].status).toBe("failed")
    h.clock.t += 16 * 60000 // 1 failure → 30 min interval
    expect((await schedulerTick(h.deps)).started).toHaveLength(0)
    h.clock.t += 15 * 60000
    expect((await schedulerTick(h.deps)).started).toHaveLength(1)
  })

  it("uses incremental once a successful catalogue checkpoint exists", async () => {
    const s = supplierConfig({ schedule: { catalogue: { every_minutes: 15 } } })
    const h = harness(s, {
      catalogue: { pages: [[rec(1, { id: "P1" })]] },
      updates: { pages: [[rec(1, { id: "P1" })]] },
    })
    await schedulerTick(h.deps)
    h.clock.t += 16 * 60000
    await schedulerTick(h.deps)
    expect(h.store.runs.map((r) => r.kind)).toEqual([
      "full_import",
      "incremental",
    ])
  })

  it("reports a start that loses the lock race without failing the tick", async () => {
    const h = harness(supplierConfig(), {
      stock: { pages: [[rec(1, { id: "A", qty: 1, at: "t1" })]] },
    })
    h.lock.held.set("supplier-sync:acme-test:stock", "someone-else")
    const t = await schedulerTick(h.deps)
    expect(t.started).toEqual([
      { supplier_id: "acme-test", domain: "stock", code: "sync_in_progress" },
    ])
  })
})

describe("abandoned runs", () => {
  it("marks a running row without a held lock as failed (abandoned), leaves held and fresh ones", async () => {
    const h = harness()
    const base = {
      supplier_id: "acme-test",
      kind: "stock_only",
      effective_kind: "stock_only",
      trigger: "scheduled",
      status: "running",
      attempt: 1,
      counts: emptyCounts(),
      error_summary: {},
      source_meta: {},
      quarantine: [],
    } as unknown as Omit<StoredRun, "id">
    const old = new Date(h.clock.t - 10 * 60000).toISOString()
    const crashed = await h.store.createRun({
      ...base,
      domain: "stock",
      started_at: old,
    })
    const live = await h.store.createRun({
      ...base,
      domain: "cost",
      started_at: old,
    })
    const fresh = await h.store.createRun({
      ...base,
      domain: "catalogue",
      started_at: new Date(h.clock.t).toISOString(),
    })
    h.lock.held.set("supplier-sync:acme-test:cost", "live-owner")
    const warns: Array<[string, unknown]> = []
    h.deps.logger = {
      info: () => undefined,
      warn: (c: string, f?: unknown) => void warns.push([c, f]),
    } as typeof h.deps.logger
    const cleaned = await cleanupAbandoned(h.deps)
    // Launch-week alert signal (B126-04): code plus ids only, nothing else.
    expect(warns).toEqual([
      [
        "supplier_sync.run_abandoned",
        { run_id: crashed.id, supplier_id: "acme-test" },
      ],
    ])
    expect(cleaned.map((r) => r.id)).toEqual([crashed.id])
    expect((await h.store.getRun(crashed.id))!).toMatchObject({
      status: "failed",
      error_summary: { abandoned: 1 },
    })
    expect((await h.store.getRun(live.id))!.status).toBe("running")
    expect((await h.store.getRun(fresh.id))!.status).toBe("running")
    expect(h.store.events).toEqual([
      expect.objectContaining({
        type: "run_failed",
        code: "abandoned",
        run_id: crashed.id,
      }),
    ])
    expect(h.lock.held.get("supplier-sync:acme-test:cost")).toBe("live-owner")
    expect(h.lock.held.has("supplier-sync:acme-test:stock")).toBe(false)
  })
})

describe("status helpers", () => {
  it("consecutive failures skip running rows and stop at the first non-failure", () => {
    expect(
      consecutiveFailures(["running", "failed", "failed", "partial", "failed"])
    ).toBe(2)
    expect(consecutiveFailures([])).toBe(0)
  })
  it("health", () => {
    expect(healthFrom([], 0)).toBe("unknown")
    expect(healthFrom(["succeeded", "succeeded"], 0)).toBe("healthy")
    expect(healthFrom(["succeeded", "partial"], 0)).toBe("degraded")
    expect(healthFrom(["failed"], 3)).toBe("failing")
  })
  it("property: succeeded implies a complete fetch, no failures and quarantine under the ratio", () => {
    const counts = fc.record({
      fetched: fc.nat(100),
      valid: fc.nat(100),
      quarantined: fc.nat(100),
      applied: fc.nat(100),
      unchanged: fc.nat(100),
      stale: fc.nat(100),
      failed: fc.nat(5),
    })
    fc.assert(
      fc.property(
        counts,
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (c, complete, aborted, vo, fatal) => {
          const s = decideStatus({
            counts: c,
            fetch_complete: complete,
            aborted,
            validation_only: vo,
            fatal,
          })
          if (s !== "succeeded") return true
          return (
            complete &&
            !aborted &&
            !fatal &&
            c.failed === 0 &&
            (c.fetched === 0 || c.quarantined / c.fetched < 0.2)
          )
        }
      )
    )
  })
})

describe("reliability metrics", () => {
  it("are null with no runs (no invented scores)", () => {
    const m = computeMetrics({
      supplier_id: "s",
      runs: [],
      events: [],
      now: NOW,
    })
    expect(m.runs).toBe(0)
    expect(m.success_rate).toBeNull()
    expect(m.auth_failures).toBeNull()
    expect(m.feed_freshness_minutes).toBeNull()
  })

  it("come from real runs and events within the window", async () => {
    const h = harness(undefined, {
      stock: {
        pages: [
          [
            rec(1, { id: "A", qty: 1, at: "t1" }),
            rec(2, { id: "B", bad: "missing_required" }),
          ],
        ],
      },
    })
    await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    h.connector.feeds.stock!.failAt = {
      at: 0,
      error: new ConnectorError("rate_limited", "x", { retry_after_s: 5 }),
    }
    await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    const old = {
      ...h.store.runs[0],
      id: "ssrun_old",
      started_at: "2026-09-01T00:00:00.000Z",
      status: "failed" as const,
    }
    const now = new Date(h.clock.t + 60000)
    const m = computeMetrics({
      supplier_id: "acme-test",
      runs: [...h.store.runs, old],
      events: h.store.events,
      now,
    })
    expect(m.runs).toBe(2)
    expect(m.success_rate).toBe(0) // 50 % quarantine → partial, then failed
    expect(m.partial_rate).toBe(0.5)
    expect(m.failure_rate).toBe(0.5)
    expect(m.invalid_rate).toBe(0.5)
    expect(m.missing_field_rate).toBe(0.5)
    expect(m.rate_limit_failures).toBe(1)
    expect(m.timeouts).toBe(0)
    expect(m.stock_update_success_rate).toBe(0)
    expect(m.cost_update_success_rate).toBeNull()
    expect(m.mean_duration_ms).toBeGreaterThan(0)
    expect(m.feed_freshness_minutes).toEqual({
      catalogue: null,
      stock: null,
      cost: null,
    })
    const m2 = computeMetrics({
      supplier_id: "acme-test",
      runs: h.store.runs,
      events: [],
      now,
      last_successful_sync_at: {
        stock: new Date(now.getTime() - 30 * 60000).toISOString(),
      },
    })
    expect(m2.feed_freshness_minutes!.stock).toBe(30)
  })
})

describe("store mapping", () => {
  it("rowToRun converts dates and drops nulls", () => {
    const r = rowToRun({
      id: "ssrun_1",
      supplier_id: "s",
      domain: "stock",
      kind: "stock_only",
      effective_kind: "stock_only",
      trigger: "manual",
      status: "succeeded",
      started_at: new Date(NOW),
      finished_at: null,
      attempt: null,
      checkpoint_in: null,
      checkpoint_out: { run_id: "x" },
      counts: emptyCounts(),
      error_summary: null,
      source_meta: null,
      catalogue_import_run_id: null,
      quarantine: null,
    })
    expect(r).toMatchObject({
      started_at: NOW.toISOString(),
      finished_at: undefined,
      attempt: 1,
      checkpoint_in: undefined,
      error_summary: {},
      quarantine: [],
    })
  })
})
