import fc from "fast-check"
import { createStockSync } from "../stock"
import { changeBp, checkMoney, createCostSync } from "../cost"
import { compareSequences } from "../ordering"
import type { StockObservation, StockState } from "../../contract"
import {
  cost,
  FakeInventory,
  FakeLinks,
  MemoryHolds,
  MemoryStore,
  NOW,
  stock,
  SUP,
  supplier,
  suppliers,
  FakeOwners,
} from "./fakes"

/**
 * Property-based tests (supplier-pipeline.md section 16, AG7-17):
 * order-independence given sequences, idempotency, stale observations never
 * change state, money is never a float.
 */

const VARIANTS = ["A", "B", "C"]
const STATES: StockState[] = [
  "in_stock",
  "out_of_stock",
  "backordered",
  "preorder",
  "discontinued",
  "unknown",
]

/** Observations with unique sequences per variant (distinct supplier events). */
const stockEvents = fc
  .uniqueArray(
    fc.record({
      v: fc.constantFrom(...VARIANTS),
      seq: fc.integer({ min: 1, max: 10_000 }),
      state: fc.constantFrom(...STATES),
      qty: fc.option(fc.integer({ min: 0, max: 1_000_000 }), {
        nil: undefined,
      }),
    }),
    { selector: (e) => `${e.v}:${e.seq}`, minLength: 1, maxLength: 25 }
  )
  .map((events) =>
    events.map((e) =>
      stock(e.v, {
        source_sequence: String(e.seq),
        stock_state: e.state,
        quantity: e.state === "out_of_stock" && e.qty ? 0 : e.qty,
      })
    )
  )

function stockWorld() {
  const store = new MemoryStore()
  const links = new FakeLinks()
  const inventory = new FakeInventory()
  for (const v of VARIANTS) {
    links.add(v)
    inventory.add(`var_${v}`, { level: 3 })
  }
  const sync = createStockSync({
    store,
    links,
    inventory,
    holds: new MemoryHolds(),
    suppliers: suppliers(supplier()),
    now: () => NOW,
  })
  const apply = (obs: StockObservation[]) =>
    sync.applyStock(SUP, obs, {
      mode: "incremental",
      run_id: "ssrun_p",
      complete_snapshot: false,
    })
  const state = () => ({
    levels: VARIANTS.map((v) => inventory.level(`var_${v}`)),
    offers: store
      .snapshot()
      .offers.map((o) => [
        o.external_variant_id,
        o.stock_state,
        o.stock_quantity,
        o.stock_source_sequence,
      ]),
  })
  return { apply, state, store, inventory }
}

/** Splits a list into consecutive chunks at the given cut points. */
function chunks<T>(items: T[], cuts: number[]): T[][] {
  const points = [...new Set(cuts.map((c) => c % (items.length + 1)))].sort(
    (a, b) => a - b
  )
  const out: T[][] = []
  let last = 0
  for (const p of [...points, items.length]) {
    if (p > last) out.push(items.slice(last, p))
    last = Math.max(last, p)
  }
  return out
}

describe("stock properties", () => {
  it("final stock does not depend on arrival order or batching", async () => {
    await fc.assert(
      fc.asyncProperty(
        stockEvents,
        fc.array(fc.nat()),
        fc.array(fc.nat()),
        async (events, perm, cuts) => {
          const a = stockWorld()
          await a.apply(events)
          const shuffled = [...events].sort(
            (x, y) =>
              (perm[events.indexOf(x)] ?? 0) - (perm[events.indexOf(y)] ?? 0)
          )
          const b = stockWorld()
          for (const batch of chunks(shuffled.reverse(), cuts))
            await b.apply(batch)
          expect(b.state()).toEqual(a.state())
        }
      ),
      { numRuns: Number(process.env.FC_RUNS || 150) }
    )
  })

  it("applying a batch twice equals applying it once", async () => {
    await fc.assert(
      fc.asyncProperty(stockEvents, async (events) => {
        const w = stockWorld()
        await w.apply(events)
        const once = {
          ...w.state(),
          full: JSON.stringify(w.store.snapshot()),
          writes: w.inventory.writes.length,
        }
        const second = await w.apply(events)
        expect({
          ...w.state(),
          full: JSON.stringify(w.store.snapshot()),
          writes: w.inventory.writes.length,
        }).toEqual(once)
        expect(
          second.every((r) => ["unchanged", "stale_update"].includes(r.outcome))
        ).toBe(true)
      }),
      { numRuns: Number(process.env.FC_RUNS || 150) }
    )
  })

  it("a stale observation never changes state", async () => {
    await fc.assert(
      fc.asyncProperty(
        stockEvents,
        fc.constantFrom(...STATES),
        fc.nat({ max: 1000 }),
        async (events, state, qty) => {
          const w = stockWorld()
          await w.apply(events)
          const before = JSON.stringify(w.store.snapshot())
          const levels = w.state().levels
          const minSeq = Math.min(
            ...events.map((e) => Number(e.source_sequence))
          )
          const target = events.find(
            (e) => Number(e.source_sequence) === minSeq
          )!.external_variant_id
          // Stale = older than both the state and the level evidence. A variant
          // that only ever reported `unknown` has no level evidence, so only an
          // `unknown` observation is stale for it.
          const hasLevel = events.some(
            (e) =>
              e.external_variant_id === target &&
              !(
                e.stock_state === "unknown" ||
                (e.stock_state === "in_stock" && e.quantity === undefined)
              )
          )
          const s = hasLevel ? state : "unknown"
          const older = stock(target, {
            source_sequence: String(minSeq - 1),
            stock_state: s,
            quantity:
              s === "out_of_stock" ? 0 : s === "unknown" ? undefined : qty,
          })
          const [r] = await w.apply([older])
          // The oldest event of that variant is ≥ minSeq, so this one is older than any stored.
          expect(r.outcome).toBe("stale_update")
          expect(JSON.stringify(w.store.snapshot())).toBe(before)
          expect(w.state().levels).toEqual(levels)
        }
      ),
      { numRuns: Number(process.env.FC_RUNS || 150) }
    )
  })
})

describe("snapshot properties (AG8-20)", () => {
  it("a complete snapshot older than stored evidence never marks offers absent", async () => {
    await fc.assert(
      fc.asyncProperty(
        stockEvents,
        fc.subarray(VARIANTS, { minLength: 1 }),
        async (events, snapVariants) => {
          const store = new MemoryStore()
          const links = new FakeLinks()
          const inventory = new FakeInventory()
          for (const v of VARIANTS) {
            links.add(v)
            inventory.add(`var_${v}`, { level: 3 })
          }
          const sync = createStockSync({
            store,
            links,
            inventory,
            holds: new MemoryHolds(),
            suppliers: suppliers(supplier({}, { stock_full_snapshot: true })),
            now: () => NOW,
          })
          await sync.applyStock(SUP, events, {
            mode: "incremental",
            run_id: "r1",
            complete_snapshot: false,
          })
          const maxSeq = Math.max(
            ...events.map((e) => Number(e.source_sequence))
          )
          fc.pre(maxSeq > 1)
          const before = store
            .snapshot()
            .offers.filter((o) => !snapVariants.includes(o.external_variant_id))
          const snapshot = snapVariants.map((v, i) =>
            stock(v, {
              source_sequence: String(1 + (i % (maxSeq - 1))),
              quantity: 1,
            })
          )
          await sync.applyStock(SUP, snapshot, {
            mode: "full_reconciliation",
            run_id: "r2",
            complete_snapshot: true,
          })
          const after = store
            .snapshot()
            .offers.filter((o) => !snapVariants.includes(o.external_variant_id))
          expect(after).toEqual(before)
        }
      ),
      { numRuns: Number(process.env.FC_RUNS || 150) }
    )
  })
})

describe("cost properties", () => {
  const costEvents = fc
    .uniqueArray(
      fc.record({
        v: fc.constantFrom(...VARIANTS),
        seq: fc.integer({ min: 1, max: 10_000 }),
        amount: fc.bigInt({ min: 1n, max: 1_000_000_000n }),
      }),
      { selector: (e) => `${e.v}:${e.seq}`, minLength: 1, maxLength: 25 }
    )
    .map((events) =>
      events.map((e) =>
        cost(e.v, e.amount.toString(), { source_sequence: String(e.seq) })
      )
    )

  function costWorld(threshold = Number.MAX_SAFE_INTEGER) {
    const store = new MemoryStore()
    const links = new FakeLinks().add("A").add("B").add("C")
    const sync = createCostSync({
      owners: new FakeOwners(),
      store,
      links,
      suppliers: suppliers(supplier({ price_alert_threshold_bp: threshold })),
      now: () => NOW,
    })
    const apply = (obs: ReturnType<typeof cost>[]) =>
      sync.applyCosts(SUP, obs, { run_id: "ssrun_p", complete_snapshot: false })
    const state = () =>
      store
        .snapshot()
        .offers.map((o) => [
          o.external_variant_id,
          o.cost_currency,
          o.cost_amount_minor,
          o.cost_source_sequence,
        ])
    return { apply, state, store }
  }

  it("final cost does not depend on arrival order (no pending review)", async () => {
    await fc.assert(
      fc.asyncProperty(costEvents, fc.array(fc.nat()), async (events, cuts) => {
        const a = costWorld()
        await a.apply(events)
        const b = costWorld()
        for (const batch of chunks([...events].reverse(), cuts))
          await b.apply(batch)
        expect(b.state()).toEqual(a.state())
        // The newest observation per variant is the current cost.
        for (const v of VARIANTS) {
          const mine = events.filter((e) => e.external_variant_id === v)
          if (!mine.length) continue
          const newest = mine.reduce((x, y) =>
            compareSequences(x.source_sequence!, y.source_sequence!) >= 0
              ? x
              : y
          )
          expect(a.state().find((o) => o[0] === v)![2]).toBe(
            newest.cost.amount_minor
          )
        }
      }),
      { numRuns: Number(process.env.FC_RUNS || 150) }
    )
  })

  it("applying a batch twice equals applying it once, with any threshold", async () => {
    await fc.assert(
      fc.asyncProperty(
        costEvents,
        fc.integer({ min: 0, max: 20_000 }),
        async (events, threshold) => {
          const w = costWorld(threshold)
          for (const e of events) await w.apply([e])
          const once = JSON.stringify(w.store.snapshot())
          for (const e of events) await w.apply([e])
          expect(JSON.stringify(w.store.snapshot())).toBe(once)
        }
      ),
      { numRuns: Number(process.env.FC_RUNS || 150) }
    )
  })

  it("money is integer minor units: no float, exponent or negative text is accepted", () => {
    const eur = new Set(["EUR"])
    fc.assert(
      fc.property(fc.double({ noNaN: true }), (d) => {
        const text = String(d)
        const ok =
          checkMoney({ currency: "EUR", amount_minor: text }, eur) === null
        expect(ok).toBe(
          /^[1-9][0-9]*$/.test(text) && BigInt(text) <= 1_000_000_000n
        )
      })
    )
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        (o, n) => {
          const bp = changeBp(o.toString(), n.toString())
          expect(bp).toMatch(/^-?[0-9]+$/)
          expect(BigInt(bp)).toBe(((n - o) * 10000n) / o)
        }
      )
    )
  })
})
