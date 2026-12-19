import { ConnectorError } from "../contract"
import { RecordingExceptionPort } from "../../ops/exception-port"
import { executeRun } from "../orchestrator/run"
import {
  harness,
  memoryLock,
  rec,
  supplierConfig,
} from "../orchestrator/__tests__/fakes"
import { LockContentionError, syncLockKey } from "../orchestrator/lock"
import { createStockSync } from "../sync/stock"
import {
  FakeInventory,
  FakeLinks,
  MemoryHolds,
  MemoryStore,
  stock,
  SUP,
  supplier,
  suppliers,
} from "../sync/__tests__/fakes"
import {
  DEFAULT_OUTAGE_POLICY,
  degradedLevel,
  outageAlertKey,
  outageBackoffMs,
  outagePolicyFromEnv,
  outageSince,
  runOutageWatch,
  type OutageView,
  type OutageWatchPorts,
} from "../outage"

/** B167-04: supplier outage degraded mode. */

const view = (over: Partial<OutageView> = {}): OutageView => ({
  status: "active",
  health: "healthy",
  last_attempted_sync_at: {},
  last_successful_sync_at: {},
  ...over,
})

describe("outage rules", () => {
  it("needs the failing mark and a failed latest stock sync", () => {
    const failing = {
      health: "failing" as const,
      last_attempted_sync_at: { stock: "2026-12-19T10:00:00Z" },
      last_successful_sync_at: { stock: "2026-12-19T09:00:00Z" },
    }
    expect(outageSince(view(failing))?.toISOString()).toBe(
      "2026-12-19T09:00:00.000Z"
    )
    expect(
      outageSince(view({ ...failing, health: "degraded", status: "failing" }))
    ).not.toBeNull()
    // one failed run is not an outage (not failing yet)
    expect(outageSince(view({ ...failing, health: "degraded" }))).toBeNull()
    // stock recovered although another domain keeps failing
    expect(
      outageSince(
        view({
          ...failing,
          last_successful_sync_at: { stock: "2026-12-19T10:00:00Z" },
        })
      )
    ).toBeNull()
    // stock never tried: nothing to protect
    expect(
      outageSince(view({ health: "failing", last_attempted_sync_at: {} }))
    ).toBeNull()
    // never succeeded: the outage counts from the latest attempt
    expect(
      outageSince(
        view({ ...failing, last_successful_sync_at: {} })
      )?.toISOString()
    ).toBe("2026-12-19T10:00:00.000Z")
  })

  it("degraded level: margin of the last-known quantity, or unavailable", () => {
    const m = { stock_mode: "margin" as const, margin_pct: 50 }
    expect(degradedLevel(10, m)).toBe(5)
    expect(degradedLevel(1, m)).toBe(0)
    expect(degradedLevel(7, { ...m, margin_pct: 20 })).toBe(5)
    expect(degradedLevel(7, { ...m, margin_pct: 0 })).toBe(7)
    expect(degradedLevel(7, { ...m, margin_pct: 100 })).toBe(0)
    expect(degradedLevel(null, m)).toBe(0)
    expect(degradedLevel(-3, m)).toBe(0)
    expect(degradedLevel(9, { stock_mode: "unavailable", margin_pct: 0 })).toBe(
      0
    )
  })

  it("reads the env with safe fallbacks", () => {
    const env = (o: Record<string, string>) => o as unknown as NodeJS.ProcessEnv
    expect(outagePolicyFromEnv(env({}))).toEqual(DEFAULT_OUTAGE_POLICY)
    expect(
      outagePolicyFromEnv(
        env({
          SUPPLIER_OUTAGE_STOCK_MODE: "Unavailable",
          SUPPLIER_OUTAGE_MARGIN_PCT: "30",
          SUPPLIER_OUTAGE_ALERT_MINUTES: "10",
        })
      )
    ).toEqual({
      stock_mode: "unavailable",
      margin_pct: 30,
      alert_after_minutes: 10,
    })
    const bad = outagePolicyFromEnv(
      env({
        SUPPLIER_OUTAGE_STOCK_MODE: "marg1n",
        SUPPLIER_OUTAGE_MARGIN_PCT: "150",
        SUPPLIER_OUTAGE_ALERT_MINUTES: "0",
      })
    )
    expect(bad).toEqual({
      stock_mode: "unavailable",
      margin_pct: 50,
      alert_after_minutes: 30,
    })
  })

  it("backoff grows with the outage, 1 to 15 minutes", () => {
    const since = new Date("2026-12-19T10:00:00Z")
    const at = (min: number) => new Date(since.getTime() + min * 60_000)
    expect(outageBackoffMs(since, at(0))).toBe(60_000)
    expect(outageBackoffMs(since, at(10))).toBe(5 * 60_000)
    expect(outageBackoffMs(since, at(600))).toBe(15 * 60_000)
  })
})

/** Ports without a concurrent run: fresh read = the listed snapshot. */
function locked(
  p: Pick<OutageWatchPorts, "listSuppliers" | "degradeStock">
): OutageWatchPorts {
  return {
    ...p,
    getSupplier: async (id) =>
      (await p.listSuppliers()).find((x) => x.id === id) ?? null,
    lock: memoryLock(),
  }
}

/** Stock sync fakes with A (5), B (10), C (out of stock) linked and owned. */
async function stockWorld() {
  const store = new MemoryStore()
  const links = new FakeLinks()
  const inventory = new FakeInventory()
  for (const v of ["A", "B", "C"]) {
    links.add(v)
    inventory.add(`var_${v}`, { level: 0 })
  }
  const sync = createStockSync({
    store,
    links,
    inventory,
    holds: new MemoryHolds(),
    suppliers: suppliers(supplier()),
    now: () => new Date("2026-11-27T12:00:00Z"),
  })
  const apply = (obs: ReturnType<typeof stock>[], run = "ssrun_1") =>
    sync.applyStock(SUP, obs, {
      mode: "incremental",
      run_id: run,
      complete_snapshot: false,
    } as any)
  await apply([
    stock("A", { quantity: 5 }),
    stock("B", { quantity: 10 }),
    stock("C", { stock_state: "out_of_stock", quantity: 0 }),
  ])
  return { store, links, inventory, sync, apply }
}

describe("degraded stock", () => {
  const margin = { stock_mode: "margin" as const, margin_pct: 50 }

  it("lowers owned in-stock levels once, never raises, keeps reservations", async () => {
    const w = await stockWorld()
    w.inventory.reserved.set("item_var_B", 7)
    expect(await w.sync.degradeForOutage(SUP, margin)).toBe(2)
    expect(w.inventory.level("var_A")).toBe(2)
    expect(w.inventory.level("var_B")).toBe(7) // 5 by margin, 7 reserved
    expect(w.inventory.level("var_C")).toBe(0)
    expect((await w.store.listOffers(SUP, ["A"]))[0].stock_stale).toBe(true)
    const writes = w.inventory.writes.length
    expect(await w.sync.degradeForOutage(SUP, margin)).toBe(0)
    expect(w.inventory.writes.length).toBe(writes)
  })

  it("unavailable mode sets levels to 0", async () => {
    const w = await stockWorld()
    await w.sync.degradeForOutage(SUP, {
      stock_mode: "unavailable",
      margin_pct: 0,
    })
    expect(w.inventory.level("var_A")).toBe(0)
    expect(w.inventory.level("var_B")).toBe(0)
  })

  it("leaves products the supplier does not own alone", async () => {
    const w = await stockWorld()
    w.inventory.add("var_A", { owner: "sup-other", level: 5 })
    await w.sync.degradeForOutage(SUP, margin)
    expect(w.inventory.level("var_A")).toBe(5)
  })

  it("the supplier's next feed restores the level, also when nothing changed", async () => {
    const w = await stockWorld()
    await w.sync.degradeForOutage(SUP, margin)
    // same order key as stored: an "unchanged" feed
    await w.apply([stock("A", { quantity: 5 })], "ssrun_2")
    expect(w.inventory.level("var_A")).toBe(5)
    expect((await w.store.listOffers(SUP, ["A"]))[0].stock_stale).toBe(false)
    // a newer observation writes its own quantity
    await w.apply(
      [stock("B", { quantity: 4, source_sequence: "2" })],
      "ssrun_3"
    )
    expect(w.inventory.level("var_B")).toBe(4)
  })

  /** Runs `between` once, after the degrade read the levels and before it writes. */
  function between(w: Awaited<ReturnType<typeof stockWorld>>, fn: () => void) {
    const load = w.inventory.loadVariants.bind(w.inventory)
    let done = false
    w.inventory.loadVariants = async (ids: string[]) => {
      const r = await load(ids)
      if (!done) {
        done = true
        fn()
      }
      return r
    }
  }
  const tight = { stock_mode: "margin" as const, margin_pct: 90 } // B: 10 -> 1

  it("an order fulfilled between the degrade's read and write leaves no more than the target available (IR-W2-217 L2)", async () => {
    const w = await stockWorld()
    w.inventory.reserved.set("item_var_B", 5) // read: level 10, reserved 5 -> floor 5
    between(w, () => {
      // Medusa fulfils the 5 reserved units: level and reservation both drop
      w.inventory.levels.set("item_var_B", 5)
      w.inventory.reserved.set("item_var_B", 0)
    })
    await w.sync.degradeForOutage(SUP, tight)
    const available =
      w.inventory.level("var_B")! -
      (w.inventory.reserved.get("item_var_B") ?? 0)
    expect(available).toBeLessThanOrEqual(1)
    expect(w.inventory.level("var_B")).toBe(1)
  })

  it("a reservation made between the degrade's read and write is kept (IR-W2-217 L2)", async () => {
    const w = await stockWorld()
    between(w, () => w.inventory.reserved.set("item_var_B", 4))
    await w.sync.degradeForOutage(SUP, tight)
    expect(w.inventory.level("var_B")).toBe(4) // never below the reservation
  })

  it("never raises a level that dropped below the target meanwhile", async () => {
    const w = await stockWorld()
    between(w, () => w.inventory.levels.set("item_var_B", 0))
    await w.sync.degradeForOutage(SUP, tight)
    expect(w.inventory.level("var_B")).toBe(0)
  })

  it("a failed level write leaves the offer unflagged for the next pass", async () => {
    const w = await stockWorld()
    w.inventory.failItems.add("item_var_A")
    expect(await w.sync.degradeForOutage(SUP, margin)).toBe(1)
    expect((await w.store.listOffers(SUP, ["A"]))[0].stock_stale).toBe(false)
    w.inventory.failItems.clear()
    expect(await w.sync.degradeForOutage(SUP, margin)).toBe(1)
    expect(w.inventory.level("var_A")).toBe(2)
  })
})

/**
 * End to end over the orchestrator fakes: the supplier's stock API times
 * out, answers 5xx or is too slow; three failed runs mark it failing, the
 * watch then degrades stock and, after the alert time, opens one exception.
 */
describe("supplier outage scenarios", () => {
  const LAST_OK = "2026-11-27T11:00:00.000Z"
  const scenarios: [string, (h: ReturnType<typeof harness>) => void][] = [
    [
      "timeout",
      (h) => {
        h.connector.feeds.stock = {
          pages: [[rec(0, { id: "A" })]],
          failAt: { at: 0, error: new ConnectorError("timeout", "slow") },
        }
      },
    ],
    [
      "5xx",
      (h) => {
        h.connector.feeds.stock = {
          pages: [[rec(0, { id: "A" })]],
          failAt: {
            at: 0,
            error: new ConnectorError("unavailable", "503", { status: 503 }),
          },
        }
      },
    ],
    [
      "slow response (the HTTP client's timeout_ms fires, see http.unit.spec)",
      (h) => {
        h.connector.feeds.stock = { pages: [[rec(0, { id: "A" })]] }
        h.connector.onFetch = () =>
          new Promise((_r, reject) =>
            setTimeout(
              () => reject(new ConnectorError("timeout", "slow response")),
              20
            )
          )
      },
    ],
  ]

  it.each(scenarios)("%s", async (_name, breakIt) => {
    const h = harness(
      supplierConfig({
        last_attempted_sync_at: { stock: LAST_OK },
        last_successful_sync_at: { stock: LAST_OK },
        health: "healthy",
      })
    )
    breakIt(h)
    const w = await stockWorld()
    const exc = new RecordingExceptionPort()
    const watch = () =>
      runOutageWatch(
        {
          listSuppliers: () => h.registry.listSuppliers(),
          getSupplier: (id) => h.registry.getSupplier(id),
          lock: h.lock, // the lock executeRun holds
          degradeStock: (_id, p, guard) =>
            w.sync.degradeForOutage(SUP, p, guard),
        },
        exc,
        DEFAULT_OUTAGE_POLICY,
        new Date(h.clock.t)
      )
    const runOnce = () =>
      executeRun(h.deps, {
        supplier_id: "acme-test",
        kind: "stock_only",
        trigger: "manual",
      })

    // One failure: not an outage yet, stock untouched.
    expect((await runOnce()).status).toBe("failed")
    expect((await watch()).in_outage).toBe(0)
    expect(w.inventory.level("var_A")).toBe(5)

    await runOnce()
    await runOnce()
    const s = (await h.registry.getSupplier("acme-test"))!
    expect(s.status).toBe("failing")
    expect(outageSince(s)?.toISOString()).toBe(LAST_OK)

    // 60 minutes since the last good stock sync: degrade and alert once.
    const r = await watch()
    expect(r).toMatchObject({
      in_outage: 1,
      degraded_offers: 2,
      alerts_opened: 1,
    })
    expect(w.inventory.level("var_A")).toBe(2)
    expect(w.inventory.level("var_B")).toBe(5)
    expect(exc.opened[0]).toMatchObject({
      kind: "shipment_delayed",
      store_id: "global",
      reason_code: "supplier_outage",
      dedupe_key: outageAlertKey("acme-test", new Date(LAST_OK)),
    })
    expect((await watch()).alerts_opened).toBe(0)
  })

  it("no alert before the alert time, only the degrade", async () => {
    const recent = "2026-11-27T11:50:00.000Z"
    const exc = new RecordingExceptionPort()
    const w = await stockWorld()
    const r = await runOutageWatch(
      locked({
        listSuppliers: async () => [
          {
            id: "acme-test",
            ...view({
              health: "failing",
              last_attempted_sync_at: { stock: "2026-11-27T12:00:00Z" },
              last_successful_sync_at: { stock: recent },
            }),
          },
        ],
        degradeStock: (_id, p) => w.sync.degradeForOutage(SUP, p),
      }),
      exc,
      DEFAULT_OUTAGE_POLICY,
      new Date("2026-11-27T12:05:00Z")
    )
    expect(r).toMatchObject({
      in_outage: 1,
      degraded_offers: 2,
      alerts_opened: 0,
    })
    expect(exc.opened).toHaveLength(0)
  })

  it("a degrade failure is counted and the alert still opens", async () => {
    const exc = new RecordingExceptionPort()
    const r = await runOutageWatch(
      locked({
        listSuppliers: async () => [
          {
            id: "acme-test",
            ...view({
              status: "failing",
              last_attempted_sync_at: { stock: "2026-11-27T12:00:00Z" },
              last_successful_sync_at: { stock: "2026-11-27T10:00:00Z" },
            }),
          },
        ],
        degradeStock: async () => {
          throw new Error("db down")
        },
      }),
      exc,
      DEFAULT_OUTAGE_POLICY,
      new Date("2026-11-27T12:05:00Z")
    )
    expect(r).toMatchObject({ failed: 1, alerts_opened: 1 })
  })
})

/**
 * IR-W2-207 M1: the watch writes absolute levels, so it must not interleave
 * with a stock run of the same supplier (the run lock syncLockKey(id,
 * "stock") that executeRun holds), and it decides "in outage" again inside
 * that lock.
 */
describe("outage watch and the stock run lock", () => {
  const FAILING: OutageView = {
    status: "failing",
    health: "failing",
    last_attempted_sync_at: { stock: "2026-11-27T11:30:00.000Z" },
    last_successful_sync_at: { stock: "2026-11-27T11:00:00.000Z" },
  }
  const at = new Date("2026-11-27T11:40:00.000Z")

  async function world(current: OutageView = FAILING) {
    const w = await stockWorld()
    const lock = memoryLock()
    let fresh: OutageView = current
    // a stock run as executeRun does it: under the lock, or refused
    const stockRun = async (quantity: number, seq: string) => {
      const key = syncLockKey(SUP, "stock")
      await lock.acquire(key, `run_${seq}`, 300)
      try {
        await w.apply(
          [stock("A", { quantity, source_sequence: seq })],
          `ssrun_${seq}`
        )
      } finally {
        await lock.release(key, `run_${seq}`)
      }
    }
    const watch = () =>
      runOutageWatch(
        {
          listSuppliers: async () => [{ id: SUP, ...FAILING }],
          getSupplier: async () => ({ id: SUP, ...fresh }),
          lock,
          degradeStock: (_id, p, guard) =>
            w.sync.degradeForOutage(SUP, p, guard),
        },
        null,
        DEFAULT_OUTAGE_POLICY,
        at
      )
    return { w, lock, stockRun, watch, recover: (v: OutageView) => (fresh = v) }
  }

  it("a stock run lowering a level during the watch never ends above the feed's quantity", async () => {
    const x = await world()
    // the run lands between the watch's read of the levels and its write
    const load = x.w.inventory.loadVariants.bind(x.w.inventory)
    let refused = false
    let injected = false
    x.w.inventory.loadVariants = async (ids: string[]) => {
      const r = await load(ids)
      if (!injected) {
        injected = true
        try {
          await x.stockRun(1, "2")
        } catch (e) {
          if (!(e instanceof LockContentionError)) throw e
          refused = true // sync_in_progress: the scheduler runs it again
        }
      }
      return r
    }
    await x.watch()
    if (refused) await x.stockRun(1, "2")
    expect(x.w.inventory.level("var_A")).toBeLessThanOrEqual(1)
  })

  it("skips a supplier whose stock run holds the lock; the next pass degrades", async () => {
    const x = await world()
    await x.lock.acquire(syncLockKey(SUP, "stock"), "run_x", 300)
    expect(await x.watch()).toMatchObject({
      in_outage: 1,
      degraded_offers: 0,
      failed: 0,
      busy: 1,
    })
    expect(x.w.inventory.level("var_A")).toBe(5)
    await x.lock.release(syncLockKey(SUP, "stock"), "run_x")
    expect((await x.watch()).degraded_offers).toBe(2)
    expect(x.w.inventory.level("var_A")).toBe(2)
    expect(x.lock.held.size).toBe(0)
  })

  it("a lost lease stops the degrade before it writes (IR-W2-217 L1)", async () => {
    const x = await world()
    const load = x.w.inventory.loadVariants.bind(x.w.inventory)
    x.w.inventory.loadVariants = async (ids: string[]) => {
      const r = await load(ids)
      x.lock.failRenewal = true // the 300 s lease ran out and was taken
      return r
    }
    expect(await x.watch()).toMatchObject({ degraded_offers: 0, failed: 1 })
    expect(x.w.inventory.level("var_A")).toBe(5)
    expect(x.w.inventory.level("var_B")).toBe(10)
  })

  it("renews the lease before every write batch of a large catalogue (IR-W2-217 L1)", async () => {
    const x = await world()
    const many = Array.from({ length: 450 }, (_, i) => `M${i}`)
    for (const v of many) {
      x.w.links.add(v)
      x.w.inventory.add(`var_${v}`, { level: 0 })
    }
    await x.w.apply(
      many.map((v) => stock(v, { quantity: 10 })),
      "ssrun_many"
    )
    const acquire = x.lock.acquire.bind(x.lock)
    let calls = 0
    x.lock.acquire = async (k: string, o: string, t: number) => {
      calls++
      return acquire(k, o, t)
    }
    expect((await x.watch()).degraded_offers).toBe(452)
    // 1 initial acquire + 1 renewal per batch of 200 offers (452 -> 3 batches)
    expect(calls).toBe(4)
    expect(x.w.inventory.level("var_M449")).toBe(5)
  })

  it("re-checks the outage inside the lock: a supplier that recovered meanwhile is left alone", async () => {
    const x = await world()
    x.recover({
      ...FAILING,
      health: "healthy",
      status: "active",
      last_successful_sync_at: { stock: "2026-11-27T11:35:00.000Z" },
    })
    expect((await x.watch()).degraded_offers).toBe(0)
    expect(x.w.inventory.level("var_A")).toBe(5)
  })
})
