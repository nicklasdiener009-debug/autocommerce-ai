import { createStockSync } from "../stock"
import { holdFingerprint, isMassZero } from "../stock-guard"
import type { SupplierSettings } from "../ports"
import {
  FakeInventory,
  FakeLinks,
  MemoryHolds,
  MemoryStore,
  NOW,
  stock,
  SUP,
  supplier,
  suppliers,
} from "./fakes"

/**
 * B130-08 stock_mass_zero guard: a stock feed that would zero more than
 * the configured share (default 80 %, at least 10 SKUs) of the supplier's
 * in-stock SKUs is held: last known stock kept, a hold (alert) opened,
 * applied only after an admin acknowledgement (a repeat never applies by
 * itself, IR-W2-130 M1).
 */
const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `V${String(i).padStart(3, "0")}`)

function setup(
  n = 20,
  mapping: Partial<SupplierSettings["mapping"]> = {},
  full = false
) {
  const store = new MemoryStore()
  const links = new FakeLinks()
  const inventory = new FakeInventory()
  const holds = new MemoryHolds()
  const warns: [string, Record<string, unknown> | undefined][] = []
  const logger = {
    info: () => {},
    warn: (c: string, f?: any) => warns.push([c, f]),
  }
  for (const v of ids(n)) {
    links.add(v)
    inventory.add(`var_${v}`, { level: 0 })
  }
  const sync = createStockSync({
    store,
    links,
    inventory,
    holds,
    logger,
    suppliers: suppliers(
      supplier(mapping, full ? { stock_full_snapshot: true } : {})
    ),
    now: () => NOW,
  })
  let seq = 1
  const run = (
    obs: ReturnType<typeof stock>[],
    run_id: string,
    complete = false
  ) =>
    sync.applyStock(SUP, obs, {
      mode: complete ? "full_reconciliation" : "incremental",
      run_id,
      complete_snapshot: complete,
    })
  const feed = (list: string[], over: Partial<ReturnType<typeof stock>>) => {
    seq += 1
    return list.map((v) => stock(v, { source_sequence: String(seq), ...over }))
  }
  const inStock = (list: string[]) =>
    feed(list, { stock_state: "in_stock", quantity: 5 })
  const zero = (list: string[]) =>
    feed(list, { stock_state: "out_of_stock", quantity: undefined })
  const levels = (list: string[]) =>
    list.map((v) => inventory.level(`var_${v}`))
  return { store, inventory, holds, sync, run, inStock, zero, levels, warns }
}

async function stocked(n = 20, mapping = {}, full = false) {
  const t = setup(n, mapping, full)
  const r = await t.run(t.inStock(ids(n)), "r0")
  expect(r.every((x) => x.outcome === "applied")).toBe(true)
  return t
}

describe("stock_mass_zero guard (B130-08)", () => {
  it("holds a feed that zeroes every in-stock SKU: nothing written, one hold open, alert logged without PII", async () => {
    const t = await stocked(20)
    const writesBefore = (await t.store.listOffers(SUP)).map((o) => ({ ...o }))
    const r = await t.run(t.zero(ids(20)), "r1")
    expect(r).toHaveLength(20)
    expect(
      r.every(
        (x) => x.outcome === "pending_review" && x.code === "stock_mass_zero"
      )
    ).toBe(true)
    expect(t.levels(ids(20)).every((l) => l === 5)).toBe(true)
    expect(await t.store.listOffers(SUP)).toEqual(writesBefore)
    const holds = [...t.holds.holds.values()]
    expect(holds).toHaveLength(1)
    expect(holds[0]).toMatchObject({
      supplier_id: SUP,
      status: "open",
      run_id: "r1",
      previously_in_stock: 20,
      would_zero: 20,
      threshold_bp: 8000,
      min_skus: 10,
      fingerprint: holdFingerprint(ids(20)),
    })
    const alerts = t.warns.filter(
      ([c]) => c === "supplier_stock_mass_zero_held"
    )
    expect(alerts).toHaveLength(1)
    expect(Object.keys(alerts[0][1]!).sort()).toEqual(
      [
        "hold",
        "previously_in_stock",
        "run",
        "supplier",
        "threshold_bp",
        "would_zero",
      ].sort()
    )
  })

  it("applies at exactly the share and holds just above it", async () => {
    const a = await stocked(20)
    const r = await a.run(a.zero(ids(16)), "r1") // 80 %: not more than 80 %
    expect(r.every((x) => x.outcome === "applied")).toBe(true)
    expect(a.holds.holds.size).toBe(0)
    const b = await stocked(20)
    const held = await b.run(b.zero(ids(17)), "r1") // 85 %
    expect(held.every((x) => x.outcome === "pending_review")).toBe(true)
    expect(b.levels(ids(17)).every((l) => l === 5)).toBe(true)
  })

  it("never holds a tiny catalogue below the minimum SKU count; the minimum is configurable", async () => {
    const tiny = await stocked(9)
    const r = await tiny.run(tiny.zero(ids(9)), "r1")
    expect(r.every((x) => x.outcome === "applied")).toBe(true)
    expect(tiny.levels(ids(9)).every((l) => l === 0)).toBe(true)
    expect(tiny.holds.holds.size).toBe(0)
    const strict = await stocked(4, { stock_mass_zero_min_skus: 3 })
    const held = await strict.run(strict.zero(ids(4)), "r1")
    expect(held.every((x) => x.outcome === "pending_review")).toBe(true)
  })

  it("threshold 10000 bp disables the share check; a lower one holds smaller drops", async () => {
    const off = await stocked(20, { stock_mass_zero_threshold_bp: 10_000 })
    const r = await off.run(off.zero(ids(20)), "r1")
    expect(r.every((x) => x.outcome === "applied")).toBe(true)
    const low = await stocked(20, { stock_mass_zero_threshold_bp: 4000 })
    const held = await low.run(low.zero(ids(10)), "r1") // 50 % > 40 %
    expect(held.every((x) => x.outcome === "pending_review")).toBe(true)
  })

  it("counts only SKUs stored as in stock: already-zero SKUs neither count nor trigger", async () => {
    const t = await stocked(20)
    // 15 legitimately sold out first (75 %, under the share): applied.
    expect(
      (await t.run(t.zero(ids(15)), "r1")).every((x) => x.outcome === "applied")
    ).toBe(true)
    // The whole catalogue again: only 5 are still in stock (< 10 minimum).
    const r = await t.run(t.zero(ids(20)), "r2")
    expect(r.filter((x) => x.outcome === "pending_review")).toHaveLength(0)
    expect(t.levels(ids(20)).every((l) => l === 0)).toBe(true)
  })

  it("applies the held feed after an admin acknowledgement and closes the hold", async () => {
    const t = await stocked(20)
    await t.run(t.zero(ids(20)), "r1")
    const [hold] = [...t.holds.holds.values()]
    const acked = await t.sync.acknowledgeHold(hold.id, "user_admin")
    expect(acked).toMatchObject({
      status: "acknowledged",
      acknowledged_by: "user_admin",
    })
    // Acknowledging alone writes no stock.
    expect(t.levels(ids(20)).every((l) => l === 5)).toBe(true)
    await expect(
      t.sync.acknowledgeHold(hold.id, "user_admin")
    ).rejects.toMatchObject({
      code: "hold_not_open",
    })
    const r = await t.run(t.zero(ids(20)), "r1-retry-after-ack")
    expect(r.every((x) => x.outcome === "applied")).toBe(true)
    expect(t.levels(ids(20)).every((l) => l === 0)).toBe(true)
    expect(t.holds.holds.get(hold.id)).toMatchObject({
      status: "closed",
      resolution: "applied_after_ack",
      closed_run_id: "r1-retry-after-ack",
    })
  })

  it("IR-W2-130 M1: later runs repeating the same zeroing set stay held until an admin acknowledges (supplier outage)", async () => {
    const t = await stocked(20)
    await t.run(t.zero(ids(20)), "r1")
    for (const run of ["r2", "r3", "r4"]) {
      const r = await t.run(t.zero(ids(20)), run)
      expect(r.every((x) => x.outcome === "pending_review")).toBe(true)
    }
    expect(t.levels(ids(20)).every((l) => l === 5)).toBe(true)
    const [hold] = [...t.holds.holds.values()]
    expect(t.holds.holds.size).toBe(1)
    expect(hold).toMatchObject({ status: "open", run_id: "r1" })
    expect(
      t.warns.filter(([c]) => c === "supplier_stock_mass_zero_held")
    ).toHaveLength(1)
    await t.sync.acknowledgeHold(hold.id, "user_1")
    const r = await t.run(t.zero(ids(20)), "r5")
    expect(r.every((x) => x.outcome === "applied")).toBe(true)
    expect(t.levels(ids(20)).every((l) => l === 0)).toBe(true)
  })

  it("is idempotent on double runs: a retried run stays held with one hold and one alert; re-running after apply changes nothing", async () => {
    const t = await stocked(20)
    await t.run(t.zero(ids(20)), "r1")
    const again = await t.run(t.zero(ids(20)), "r1") // same run retried
    expect(again.every((x) => x.outcome === "pending_review")).toBe(true)
    expect(t.holds.holds.size).toBe(1)
    expect(
      t.warns.filter(([c]) => c === "supplier_stock_mass_zero_held")
    ).toHaveLength(1)
    expect(t.levels(ids(20)).every((l) => l === 5)).toBe(true)
    // Acknowledged and applied, then the same run delivered twice more.
    await t.sync.acknowledgeHold([...t.holds.holds.values()][0].id, "user_1")
    await t.run(t.zero(ids(20)), "r2")
    const z = t.zero(ids(20))
    const r3 = await t.run(z, "r3")
    const r3b = await t.run(z, "r3")
    for (const r of [r3, r3b])
      expect(r.every((x) => x.outcome !== "pending_review")).toBe(true)
    expect(t.holds.holds.size).toBe(1)
    expect(t.levels(ids(20)).every((l) => l === 0)).toBe(true)
  })

  it("a different zeroing set supersedes the open hold instead of applying", async () => {
    const t = await stocked(30)
    await t.run(t.zero(ids(30).slice(0, 25)), "r1")
    const r = await t.run(t.zero(ids(30).slice(5, 30)), "r2")
    expect(r.every((x) => x.outcome === "pending_review")).toBe(true)
    const all = [...t.holds.holds.values()]
    expect(all.map((h) => [h.status, h.resolution])).toEqual([
      ["closed", "superseded"],
      ["open", null],
    ])
    expect(t.levels(ids(30)).every((l) => l === 5)).toBe(true)
  })

  it("an acknowledgement covers only the acknowledged SKU set", async () => {
    const t = await stocked(30)
    await t.run(t.zero(ids(30).slice(0, 25)), "r1")
    const [hold] = [...t.holds.holds.values()]
    await t.sync.acknowledgeHold(hold.id, "user_admin")
    const r = await t.run(t.zero(ids(30)), "r2") // a larger set
    expect(r.every((x) => x.outcome === "pending_review")).toBe(true)
    expect(t.holds.holds.get(hold.id)).toMatchObject({
      resolution: "superseded",
    })
  })

  it("a later complete snapshot that is not a mass zero supersedes the hold; full snapshots are held too", async () => {
    const t = setup(20, {}, true)
    await t.run(t.inStock(ids(20)), "r0", true)
    const held = await t.run(t.zero(ids(20)), "r1", true)
    expect(held.every((x) => x.outcome === "pending_review")).toBe(true)
    // No absent-from-snapshot marking happened while held.
    expect(
      (await t.store.listOffers(SUP)).every((o) => o.stock_state === "in_stock")
    ).toBe(true)
    const ok = await t.run(t.inStock(ids(20)), "r2", true)
    expect(ok.every((x) => x.outcome !== "pending_review")).toBe(true)
    const [hold] = [...t.holds.holds.values()]
    expect(hold).toMatchObject({ status: "closed", resolution: "superseded" })
  })

  it("a failed hold close never fails the applied run", async () => {
    const t = await stocked(20)
    await t.run(t.zero(ids(20)), "r1")
    await t.sync.acknowledgeHold([...t.holds.holds.values()][0].id, "user_1")
    t.holds.failClose = true
    const r = await t.run(t.zero(ids(20)), "r2")
    expect(r.every((x) => x.outcome === "applied")).toBe(true)
    expect(
      t.warns.some(([c]) => c === "supplier_stock_hold_close_failed")
    ).toBe(true)
  })

  it("pure helpers: strict share, minimum, order-independent fingerprint", () => {
    expect(isMassZero(16, 20, 8000, 10)).toBe(false)
    expect(isMassZero(17, 20, 8000, 10)).toBe(true)
    expect(isMassZero(9, 9, 8000, 10)).toBe(false)
    expect(isMassZero(10, 10, 10_000, 10)).toBe(false)
    expect(holdFingerprint(["B", "A", "A"])).toBe(holdFingerprint(["A", "B"]))
    expect(holdFingerprint(["A"])).not.toBe(holdFingerprint(["A", "B"]))
  })
})
