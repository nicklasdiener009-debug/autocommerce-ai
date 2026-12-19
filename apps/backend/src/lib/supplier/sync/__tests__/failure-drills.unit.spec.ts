import { createCostSync } from "../cost"
import { createStockSync } from "../stock"
import {
  cost,
  FakeInventory,
  FakeLinks,
  FakeOwners,
  MemoryHolds,
  MemoryStore,
  NOW,
  stock,
  SUP,
  supplier,
  suppliers,
} from "./fakes"

/**
 * B125-06 supplier feed failure drills against the sync services: a price
 * spike, a stock feed that zeroes every SKU, and a mixed malformed feed.
 * (Empty feeds and wholly malformed feeds are covered in stock.unit,
 * cost.unit, orchestrator.unit and connectors.unit.) Nothing may wipe the
 * catalogue: links, offers and Medusa prices stay, and a problem is visible
 * as an alert or a per-item outcome.
 */
function setup() {
  const store = new MemoryStore()
  const links = new FakeLinks()
  const inventory = new FakeInventory()
  for (const v of ["A", "B", "C"]) {
    links.add(v)
    inventory.add(`var_${v}`, { level: 5 })
  }
  const s = suppliers(supplier())
  const base = { store, links, suppliers: s, now: () => NOW }
  return {
    store,
    inventory,
    costSync: createCostSync({ ...base, owners: new FakeOwners() }),
    stockSync: createStockSync({
      ...base,
      inventory,
      holds: new MemoryHolds(),
    }),
  }
}

describe("supplier feed failure drills (B125-06)", () => {
  it("a 10x price spike is held, the current cost kept and an alert is open", async () => {
    const t = setup()
    const opts = { run_id: "r1", complete_snapshot: false } as any
    await t.costSync.applyCosts(SUP, [cost("A", "1000")], opts)
    const r = await t.costSync.applyCosts(
      SUP,
      [cost("A", "10000", { source_sequence: "2" })],
      { ...opts, run_id: "r2" }
    )
    expect(r[0]).toMatchObject({ outcome: "pending_review" })
    const [offer] = await t.store.listOffers(SUP, ["A"])
    expect(offer.cost_amount_minor).toBe("1000")
    const open = [...t.store.alerts.values()].filter((a) => a.pending)
    expect(open).toHaveLength(1)
    expect(t.inventory.level("var_A")).toBe(5)
  })

  it("a feed that sets every SKU out of stock zeroes levels only: links and offers survive and the next feed restores them", async () => {
    const t = setup()
    const base = { mode: "incremental", complete_snapshot: false } as any
    const zero = ["A", "B", "C"].map((id) =>
      stock(id, { stock_state: "out_of_stock", quantity: undefined })
    )
    const r = await t.stockSync.applyStock(SUP, zero, {
      ...base,
      run_id: "r1",
    })
    expect(r.every((x) => x.outcome === "applied")).toBe(true)
    expect(["A", "B", "C"].map((v) => t.inventory.level(`var_${v}`))).toEqual([
      0, 0, 0,
    ])
    const offers = await t.store.listOffers(SUP, ["A", "B", "C"])
    expect(offers).toHaveLength(3)
    expect(offers.every((o) => o.variant_id)).toBe(true)
    await t.stockSync.applyStock(
      SUP,
      ["A", "B", "C"].map((id) =>
        stock(id, { quantity: 9, source_sequence: "2" })
      ),
      { ...base, run_id: "r2" }
    )
    expect(["A", "B", "C"].map((v) => t.inventory.level(`var_${v}`))).toEqual([
      9, 9, 9,
    ])
  })

  it("invalid items in a mixed feed are rejected one by one and never change the good ones' neighbours", async () => {
    const t = setup()
    const r = await t.stockSync.applyStock(
      SUP,
      [
        stock("A", { quantity: 7 }),
        stock("B", { quantity: -3 }),
        stock("C", { stock_state: "bogus" as any }),
      ],
      { mode: "incremental", run_id: "r1", complete_snapshot: false } as any
    )
    expect(r.map((x) => x.outcome)).toEqual(["applied", "rejected", "rejected"])
    expect(t.inventory.level("var_A")).toBe(7)
    expect(t.inventory.level("var_B")).toBe(5)
    expect(t.inventory.level("var_C")).toBe(5)
  })
})
