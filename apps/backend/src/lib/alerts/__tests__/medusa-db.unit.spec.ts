import {
  ACTIVE_KEY,
  DbAlertStateStore,
  DbBannerSink,
  JOB_FAILURE_CAP,
  JOB_WINDOW_MS,
  STATE_KEY,
  activeAlerts,
  pgAlertDb,
  recordJobFailure,
  type AlertDb,
} from "../medusa"

function memDb(): AlertDb & { kv: Map<string, unknown> } {
  const kv = new Map<string, unknown>()
  return {
    kv,
    get: async (k: string) => (kv.has(k) ? (kv.get(k) as any) : null),
    set: async (k: string, v: unknown) => void kv.set(k, v),
    addJobFailure: async () => undefined,
    jobFailureCounts: async () => ({}),
  } as any
}

const alert = (rule: string, key: string, kind: string): any => ({
  rule,
  key,
  kind,
})

describe("DbAlertStateStore", () => {
  it("loads an empty state when none is stored and saves under the state key", async () => {
    const db = memDb()
    const s = new DbAlertStateStore(db)
    expect(await s.load()).toEqual({})
    await s.save({ a: { since: 1 } } as any)
    expect(db.kv.get(STATE_KEY)).toEqual({ a: { since: 1 } })
    expect(await s.load()).toEqual({ a: { since: 1 } })
  })
})

describe("DbBannerSink", () => {
  it("shows a new alert first, replaces the same rule and key, and removes it on recovery", async () => {
    const db = memDb()
    const sink = new DbBannerSink(db)
    await sink.deliver(alert("r1", "k1", "firing"))
    await sink.deliver(alert("r2", "k2", "firing"))
    expect((db.kv.get(ACTIVE_KEY) as any[]).map((a) => a.rule)).toEqual([
      "r2",
      "r1",
    ])
    await sink.deliver(alert("r1", "k1", "reminder"))
    expect(
      (db.kv.get(ACTIVE_KEY) as any[]).map((a) => `${a.rule}:${a.kind}`)
    ).toEqual(["r1:reminder", "r2:firing"])
    await sink.deliver(alert("r1", "k1", "recovered"))
    expect((db.kv.get(ACTIVE_KEY) as any[]).map((a) => a.rule)).toEqual(["r2"])
  })
  it("a recovery of an unknown alert changes nothing harmful", async () => {
    const db = memDb()
    await new DbBannerSink(db).deliver(alert("x", "y", "recovered"))
    expect(db.kv.get(ACTIVE_KEY)).toEqual([])
  })
})

describe("pgAlertDb", () => {
  function knex(rows: any[] = []) {
    const calls: { sql: string; bindings?: unknown[] }[] = []
    return {
      calls,
      raw: jest.fn(async (sql: string, bindings?: unknown[]) => {
        calls.push({ sql, bindings })
        return { rows }
      }),
    }
  }
  it("get returns null when absent and the stored value when present", async () => {
    expect(await pgAlertDb(knex([]) as any).get("k")).toBeNull()
    expect(
      await pgAlertDb(knex([{ value: { a: 1 } }]) as any).get("k")
    ).toEqual({ a: 1 })
  })
  it("set upserts JSON and un-deletes", async () => {
    const k = knex()
    await pgAlertDb(k as any).set("state", { a: 1 })
    expect(k.calls[0].sql).toMatch(/on conflict \(id\) do update/)
    expect(k.calls[0].sql).toMatch(/deleted_at = null/)
    expect(k.calls[0].bindings).toEqual(["state", '{"a":1}'])
  })
  it("addJobFailure prunes to the window and the cap before inserting", async () => {
    const k = knex()
    const at = Date.parse("2026-12-10T10:00:00Z")
    await pgAlertDb(k as any).addJobFailure("ac-x", at)
    expect(k.calls).toHaveLength(2)
    expect(k.calls[0].sql).toMatch(/^delete from ops_job_failure/)
    expect(k.calls[0].bindings).toEqual([
      "ac-x",
      new Date(at - JOB_WINDOW_MS).toISOString(),
      "ac-x",
      JOB_FAILURE_CAP - 1,
    ])
    expect(k.calls[1].sql).toMatch(/^insert into ops_job_failure/)
    expect(k.calls[1].bindings?.[1]).toBe("ac-x")
    expect(String(k.calls[1].bindings?.[0])).toMatch(/^opsjf_/)
  })
  it("jobFailureCounts prunes older rows and returns numeric counts per job", async () => {
    const k = knex([
      { job: "a", n: "3" },
      { job: "b", n: 1 },
    ])
    const out = await pgAlertDb(k as any).jobFailureCounts(
      Date.parse("2026-12-10T10:00:00Z")
    )
    expect(k.calls[0].sql).toMatch(/^delete from ops_job_failure where at </)
    expect(out).toEqual({ a: 3, b: 1 })
  })
})

describe("container helpers", () => {
  const container = (knex: any) => ({ resolve: () => knex }) as any
  it("activeAlerts is [] when nothing is stored", async () => {
    expect(
      await activeAlerts(container({ raw: async () => ({ rows: [] }) }))
    ).toEqual([])
  })
  it("recordJobFailure never throws, even when the database does", async () => {
    await expect(
      recordJobFailure(
        container({
          raw: async () => {
            throw new Error("db down")
          },
        }),
        "job"
      )
    ).resolves.toBeUndefined()
  })
})
