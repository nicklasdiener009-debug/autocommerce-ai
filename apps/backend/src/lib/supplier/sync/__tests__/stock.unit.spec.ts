import { createStockSync, targetLevel, validateStock } from "../stock"
import { SyncError, type SupplierSettings } from "../ports"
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
  T0,
} from "./fakes"

/** Stock synchronisation (supplier-pipeline.md section 8; PROMPT-004 11.3). */

function setup(s: SupplierSettings = supplier()) {
  const store = new MemoryStore()
  const links = new FakeLinks()
  const inventory = new FakeInventory()
  const sync = createStockSync({
    store,
    links,
    inventory,
    holds: new MemoryHolds(),
    suppliers: suppliers(s),
    now: () => NOW,
  })
  const run = (
    obs: ReturnType<typeof stock>[],
    opts: Record<string, unknown> = {}
  ) =>
    sync.applyStock(SUP, obs, {
      mode: "incremental",
      run_id: "ssrun_1",
      complete_snapshot: false,
      ...opts,
    } as any)
  return { store, links, inventory, sync, run }
}

/** Links A, B, C to owned Medusa variants with existing levels. */
function linked(s?: SupplierSettings) {
  const t = setup(s)
  for (const v of ["A", "B", "C"]) {
    t.links.add(v)
    t.inventory.add(`var_${v}`, { level: 3 })
  }
  return t
}

describe("stock rules", () => {
  it("maps states to Medusa levels", () => {
    expect(targetLevel("in_stock", 7, 3)).toBe(7)
    for (const s of [
      "out_of_stock",
      "discontinued",
      "backordered",
      "preorder",
    ] as const) {
      expect(targetLevel(s, null, 3)).toBe(0)
    }
    expect(targetLevel("unknown", null, 3)).toBeNull()
    expect(targetLevel("unknown", null, null)).toBe(0)
  })

  it("validates quantities, states and conflicts", () => {
    const v = (o: object) => validateStock(SUP, stock("A", o as any))
    expect(v({ quantity: -1 })).toEqual({ ok: false, code: "invalid_quantity" })
    expect(v({ quantity: 1.5 })).toEqual({
      ok: false,
      code: "invalid_quantity",
    })
    expect(v({ quantity: 1_000_001 })).toEqual({
      ok: false,
      code: "invalid_quantity",
    })
    expect(v({ quantity: "5" })).toEqual({
      ok: false,
      code: "invalid_quantity",
    })
    expect(v({ stock_state: "out_of_stock", quantity: 2 })).toEqual({
      ok: false,
      code: "conflicting_stock",
    })
    expect(v({ stock_state: "lots" })).toEqual({
      ok: false,
      code: "invalid_state",
    })
    expect(v({ supplier_id: "other" })).toEqual({
      ok: false,
      code: "supplier_mismatch",
    })
    expect(v({ external_variant_id: "../x" })).toEqual({
      ok: false,
      code: "invalid_identifier",
    })
    expect(v({ observed_at: "yesterday" })).toEqual({
      ok: false,
      code: "invalid_timestamp",
    })
    expect(v({ source_updated_at: "2026-11-27" })).toEqual({
      ok: false,
      code: "invalid_timestamp",
    })
    const unknown = v({ quantity: undefined })
    expect(unknown.ok && unknown.value.state).toBe("unknown")
    const zero = v({ stock_state: "out_of_stock", quantity: 0 })
    expect(zero.ok && zero.value.quantity).toBe(0)
  })
})

describe("applyStock", () => {
  it("applies supplier quantities and states to linked variants only", async () => {
    const t = linked()
    const r = await t.run([
      stock("A", { quantity: 7 }),
      stock("B", { stock_state: "out_of_stock", quantity: undefined }),
      stock("C", { stock_state: "discontinued", quantity: undefined }),
      stock("X"),
    ])
    expect(r).toEqual([
      { external_variant_id: "A", outcome: "applied" },
      { external_variant_id: "B", outcome: "applied" },
      { external_variant_id: "C", outcome: "applied" },
      { external_variant_id: "X", outcome: "not_linked" },
    ])
    expect([
      t.inventory.level("var_A"),
      t.inventory.level("var_B"),
      t.inventory.level("var_C"),
    ]).toEqual([7, 0, 0])
    const [a] = await t.store.listOffers(SUP, ["A"])
    expect(a).toMatchObject({
      stock_state: "in_stock",
      stock_quantity: 7,
      stock_source_sequence: "1",
      stock_run_id: "ssrun_1",
      variant_id: "var_A",
    })
    expect(await t.store.listOffers(SUP, ["X"])).toEqual([])
  })

  it("keeps an existing level for unknown and in_stock without quantity; sets 0 for a variant without one", async () => {
    const t = linked()
    t.links.add("N")
    t.inventory.add("var_N")
    const r = await t.run([
      stock("A", { stock_state: "unknown", quantity: undefined }),
      stock("B", { quantity: undefined }),
      stock("N", { stock_state: "unknown", quantity: undefined }),
    ])
    expect(r.map((x) => x.outcome)).toEqual(["applied", "applied", "applied"])
    expect(t.inventory.level("var_A")).toBe(3)
    expect(t.inventory.level("var_B")).toBe(3)
    expect(t.inventory.level("var_N")).toBe(0)
    expect(t.inventory.writes.flat()).toEqual([
      { inventory_item_id: "item_var_N", quantity: 0, create: true },
    ])
    expect((await t.store.listOffers(SUP, ["B"]))[0].stock_state).toBe(
      "unknown"
    )
  })

  it("writes every inventory item of a variant and backorder states as 0", async () => {
    const t = setup()
    t.links.add("K")
    t.inventory.add("var_K", { level: 9, items: ["i1", "i2"] })
    await t.run([
      stock("K", { stock_state: "backordered", quantity: undefined }),
    ])
    expect(t.inventory.levels.get("i1")).toBe(0)
    expect(t.inventory.levels.get("i2")).toBe(0)
  })

  it("rejects invalid observations and keeps the previous level", async () => {
    const t = linked()
    const r = await t.run([
      stock("A", { quantity: -4 }),
      stock("B", { stock_state: "out_of_stock", quantity: 3 }),
      { ...stock("C"), quantity: Number.NaN },
    ])
    expect(r.map((x) => [x.outcome, x.code])).toEqual([
      ["rejected", "invalid_quantity"],
      ["rejected", "conflicting_stock"],
      ["rejected", "invalid_quantity"],
    ])
    expect(t.inventory.writes).toEqual([])
    expect(t.store.offers.size).toBe(0)
  })

  it("never touches products of other sources, seed or admin products", async () => {
    const t = setup()
    t.links.add("S").add("O").add("M").add("E")
    t.inventory.add("var_S", { owner: null, level: 4 })
    t.inventory.add("var_O", { owner: "sup-other-supplier", level: 4 })
    t.inventory.add("var_E", { level: 4, items: [] })
    // An operator catalogue import under the bare supplier ID (`<id>:x`,
    // contract v1.3 / security M4) is not the supplier's product.
    t.links.add("X")
    t.inventory.add("var_X", { owner: SUP, level: 4 })
    const r = await t.run([
      stock("S"),
      stock("O"),
      stock("M"),
      stock("E"),
      stock("X"),
    ])
    expect(r.map((x) => [x.outcome, x.code])).toEqual([
      ["rejected", "not_owned"],
      ["rejected", "not_owned"],
      ["not_linked", "variant_missing"],
      ["rejected", "no_inventory_item"],
      ["rejected", "not_owned"],
    ])
    expect(t.inventory.writes).toEqual([])
    expect(t.inventory.level("var_X")).toBe(4)
  })

  it("orders by source sequence: older is stale, equal is a no-op, numeric comparison", async () => {
    const t = linked()
    await t.run([stock("A", { quantity: 9, source_sequence: "9" })])
    expect(
      await t.run([stock("A", { quantity: 1, source_sequence: "8" })])
    ).toEqual([{ external_variant_id: "A", outcome: "stale_update" }])
    expect(
      await t.run([stock("A", { quantity: 9, source_sequence: "9" })])
    ).toEqual([{ external_variant_id: "A", outcome: "unchanged" }])
    expect(
      await t.run([stock("A", { quantity: 2, source_sequence: "9" })])
    ).toEqual([
      {
        external_variant_id: "A",
        outcome: "unchanged",
        code: "order_key_equal_conflict",
      },
    ])
    expect(t.inventory.level("var_A")).toBe(9)
    expect(
      await t.run([stock("A", { quantity: 10, source_sequence: "10" })])
    ).toEqual([{ external_variant_id: "A", outcome: "applied" }])
    expect(t.inventory.level("var_A")).toBe(10)
  })

  it("requires the ordering key of the configured mode", async () => {
    const seqMode = linked()
    expect(
      (await seqMode.run([stock("A", { source_sequence: undefined })]))[0]
    ).toMatchObject({ code: "ordering_key_missing" })
    expect(
      (await seqMode.run([stock("A", { source_sequence: "a b" })]))[0]
    ).toMatchObject({ code: "invalid_sequence" })

    const ts = linked(supplier({ ordering: "source_timestamp" }))
    expect((await ts.run([stock("A")]))[0]).toMatchObject({
      outcome: "rejected",
      code: "ordering_key_missing",
    })
    expect(
      (
        await ts.run([
          stock("A", { source_updated_at: "2027-01-01T00:00:00Z" }),
        ])
      )[0]
    ).toMatchObject({ code: "timestamp_in_future" })
    await ts.run([
      stock("A", { quantity: 4, source_updated_at: "2026-11-27T09:00:00Z" }),
    ])
    expect(
      (
        await ts.run([
          stock("A", {
            quantity: 1,
            source_updated_at: "2026-11-27T08:00:00+00:00",
          }),
        ])
      )[0].outcome
    ).toBe("stale_update")
    expect(ts.inventory.level("var_A")).toBe(4)

    const feed = linked(supplier({ ordering: "feed_timestamp" }))
    expect((await feed.run([stock("A")]))[0]).toMatchObject({
      code: "ordering_key_missing",
    })
    expect(
      (
        await feed.run([stock("A", { quantity: 8 })], {
          feed_generated_at: "2026-11-27T09:00:00Z",
        })
      )[0].outcome
    ).toBe("applied")
    expect(
      (
        await feed.run([stock("A", { quantity: 1 })], {
          feed_generated_at: "2026-11-27T08:00:00Z",
        })
      )[0].outcome
    ).toBe("stale_update")
    expect(
      (await feed.run([stock("A")], { feed_generated_at: "not a time" }))[0]
    ).toMatchObject({ code: "invalid_timestamp" })
  })

  it("keeps the newest known level when a newer unknown arrives first (out of order)", async () => {
    const inOrder = linked()
    await inOrder.run([
      stock("A", {
        quantity: 0,
        stock_state: "out_of_stock",
        source_sequence: "1",
      }),
    ])
    await inOrder.run([
      stock("A", {
        stock_state: "unknown",
        quantity: undefined,
        source_sequence: "2",
      }),
    ])
    const outOfOrder = linked()
    await outOfOrder.run([
      stock("A", {
        stock_state: "unknown",
        quantity: undefined,
        source_sequence: "2",
      }),
    ])
    const r = await outOfOrder.run([
      stock("A", {
        quantity: 0,
        stock_state: "out_of_stock",
        source_sequence: "1",
      }),
    ])
    expect(r).toEqual([
      {
        external_variant_id: "A",
        outcome: "applied",
        code: "level_from_older_state",
      },
    ])
    for (const t of [inOrder, outOfOrder]) {
      expect(t.inventory.level("var_A")).toBe(0)
      expect((await t.store.listOffers(SUP, ["A"]))[0]).toMatchObject({
        stock_state: "unknown",
        stock_source_sequence: "2",
        stock_level_sequence: "1",
      })
    }
    // Older than both pieces of evidence: stale.
    expect(
      (
        await outOfOrder.run([
          stock("A", { quantity: 9, source_sequence: "0" }),
        ])
      )[0].outcome
    ).toBe("stale_update")
  })

  it("arrival ordering rejects a run older than the newest applied run", async () => {
    const t = linked(supplier({ ordering: "arrival" }))
    await t.run([stock("A", { quantity: 6 })], {
      run_started_at: "2026-11-27T11:00:00Z",
    })
    const r = await t.run(
      [stock("A", { quantity: 1 }), stock("B", { quantity: 1 })],
      { run_started_at: "2026-11-27T10:00:00Z" }
    )
    expect(r.map((x) => x.code)).toEqual(["stale_run", "stale_run"])
    expect([t.inventory.level("var_A"), t.inventory.level("var_B")]).toEqual([
      6, 3,
    ])
    // Without a run start, observed_at is the arrival time.
    expect(
      (
        await t.run([
          stock("B", { quantity: 2, observed_at: "2026-11-27T11:30:00Z" }),
        ])
      )[0].outcome
    ).toBe("applied")
  })

  it("picks the newest observation per variant in one batch, whatever the feed order", async () => {
    const t = linked()
    const r = await t.run([
      stock("A", { quantity: 3, source_sequence: "3" }),
      stock("A", { quantity: 5, source_sequence: "5" }),
      stock("A", { quantity: 5, source_sequence: "5" }),
      stock("A", { quantity: 4, source_sequence: "4" }),
    ])
    expect(r.map((x) => [x.outcome, x.code])).toEqual([
      ["stale_update", "superseded_in_batch"],
      ["applied", undefined],
      ["unchanged", "duplicate_in_batch"],
      ["stale_update", "superseded_in_batch"],
    ])
    expect(t.inventory.level("var_A")).toBe(5)
  })

  it("fails an empty feed unless the supplier declares it valid; refuses unsafe reconciliation", async () => {
    const t = linked()
    await expect(t.run([])).rejects.toMatchObject({ code: "empty_feed" })
    await expect(
      t.run([stock("A")], {
        mode: "full_reconciliation",
        complete_snapshot: true,
      })
    ).rejects.toMatchObject({
      code: "full_reconciliation_not_allowed",
    })
    const full = linked(supplier({}, { stock_full_snapshot: true }))
    await expect(
      full.run([stock("A")], {
        mode: "full_reconciliation",
        complete_snapshot: false,
      })
    ).rejects.toBeInstanceOf(SyncError)
    expect(full.inventory.writes).toEqual([])
    expect(await linked(supplier({ empty_feed_valid: true })).run([])).toEqual(
      []
    )
    await expect(
      createStockSync({
        store: new MemoryStore(),
        links: new FakeLinks(),
        inventory: new FakeInventory(),
        holds: new MemoryHolds(),
        suppliers: suppliers(null),
      }).applyStock(SUP, [stock("A")], {
        mode: "incremental",
        run_id: "r",
        complete_snapshot: false,
      })
    ).rejects.toMatchObject({ code: "supplier_not_found" })
  })

  it("full reconciliation marks offers absent from a complete snapshot unknown, never 0", async () => {
    const t = linked(supplier({}, { stock_full_snapshot: true }))
    await t.run([stock("A", { quantity: 4 }), stock("B", { quantity: 6 })])
    const r = await t.run([stock("A", { quantity: 4, source_sequence: "2" })], {
      mode: "full_reconciliation",
      complete_snapshot: true,
      run_id: "ssrun_2",
    })
    expect(r).toEqual([
      { external_variant_id: "A", outcome: "unchanged" },
      {
        external_variant_id: "B",
        outcome: "applied",
        code: "absent_from_snapshot",
      },
    ])
    expect((await t.store.listOffers(SUP, ["B"]))[0]).toMatchObject({
      stock_state: "unknown",
      stock_quantity: null,
    })
    expect(t.inventory.level("var_B")).toBe(6)
    // A second identical reconciliation does not repeat the change.
    const again = await t.run(
      [stock("A", { quantity: 4, source_sequence: "2" })],
      { mode: "full_reconciliation", complete_snapshot: true }
    )
    expect(again).toEqual([{ external_variant_id: "A", outcome: "unchanged" }])
  })

  it("an old complete snapshot after a newer update changes nothing (AG8-20)", async () => {
    const full = supplier(
      { ordering: "feed_timestamp" },
      { stock_full_snapshot: true }
    )
    const t = linked(full)
    const T1 = "2026-11-27T09:00:00Z"
    const T2 = "2026-11-27T10:00:00Z"
    await t.run([stock("A", { quantity: 4 }), stock("B", { quantity: 6 })], {
      feed_generated_at: T2,
    })
    const before = JSON.stringify(t.store.snapshot())
    const r = await t.run([stock("A", { quantity: 1 })], {
      mode: "full_reconciliation",
      complete_snapshot: true,
      feed_generated_at: T1,
    })
    expect(r).toEqual([{ external_variant_id: "A", outcome: "stale_update" }])
    expect(JSON.stringify(t.store.snapshot())).toBe(before)
    expect([t.inventory.level("var_A"), t.inventory.level("var_B")]).toEqual([
      4, 6,
    ])

    // Sequence mode: a snapshot whose newest key is older than an offer's evidence is stale.
    const s = linked(supplier({}, { stock_full_snapshot: true }))
    await s.run([
      stock("A", { quantity: 4, source_sequence: "3" }),
      stock("B", { quantity: 6, source_sequence: "9" }),
    ])
    const r2 = await s.run(
      [stock("A", { quantity: 4, source_sequence: "5" })],
      {
        mode: "full_reconciliation",
        complete_snapshot: true,
      }
    )
    expect(r2).toEqual([{ external_variant_id: "A", outcome: "unchanged" }])
    expect((await s.store.listOffers(SUP, ["B"]))[0].stock_state).toBe(
      "in_stock"
    )
  })

  it("never writes a level below the reserved quantity and reports it (AG8-21)", async () => {
    const t = linked()
    t.inventory.reserved.set("item_var_A", 2)
    const r = await t.run([
      stock("A", { stock_state: "out_of_stock", quantity: 0 }),
    ])
    expect(r).toEqual([
      {
        external_variant_id: "A",
        outcome: "applied",
        code: "level_clamped_to_reserved",
      },
    ])
    expect(t.inventory.level("var_A")).toBe(2)
    expect((await t.store.listOffers(SUP, ["A"]))[0]).toMatchObject({
      stock_state: "out_of_stock",
      stock_quantity: 0,
    })
  })

  it("isolates a failing inventory write and retries it on the next run", async () => {
    const t = linked()
    t.inventory.failItems.add("item_var_B")
    const r = await t.run([
      stock("A", { quantity: 8 }),
      stock("B", { quantity: 8 }),
    ])
    expect(r).toEqual([
      { external_variant_id: "A", outcome: "applied" },
      {
        external_variant_id: "B",
        outcome: "failed",
        code: "inventory_write_failed",
      },
    ])
    expect(t.inventory.level("var_B")).toBe(3)
    expect(
      (await t.store.listOffers(SUP, ["B"]))[0].stock_source_sequence
    ).toBeNull()
    t.inventory.failItems.clear()
    expect((await t.run([stock("B", { quantity: 8 })]))[0].outcome).toBe(
      "applied"
    )
    expect(t.inventory.level("var_B")).toBe(8)
  })

  it("reports a failed offer write; the next run re-applies idempotently", async () => {
    const t = linked()
    t.store.failCommitFor.add("A")
    const r = await t.run([
      stock("A", { quantity: 8 }),
      stock("B", { quantity: 2 }),
    ])
    expect(r.map((x) => x.outcome)).toEqual(["failed", "applied"])
    expect(r[0].code).toBe("offer_write_failed")
    t.store.failCommitFor.clear()
    expect((await t.run([stock("A", { quantity: 8 })]))[0].outcome).toBe(
      "applied"
    )
    expect(t.inventory.level("var_A")).toBe(8)
  })

  it("reports unchanged when a newer observation changes nothing", async () => {
    const t = linked()
    await t.run([stock("A", { quantity: 3 })])
    const r = await t.run([
      stock("A", {
        quantity: 3,
        source_sequence: "2",
        observed_at: "2026-11-27T11:00:00Z",
      }),
    ])
    expect(r).toEqual([{ external_variant_id: "A", outcome: "unchanged" }])
    expect((await t.store.listOffers(SUP, ["A"]))[0].stock_observed_at).toBe(
      "2026-11-27T11:00:00.000Z"
    )
  })
})

describe("markStale", () => {
  it("flags offers without fresh data and leaves levels and state unchanged", async () => {
    const t = linked(supplier({ stock_max_age_minutes: 60 }))
    await t.run([
      stock("A", { quantity: 4 }),
      stock("B", { quantity: 2, observed_at: "2026-11-27T11:30:00Z" }),
    ])
    expect(await t.sync.markStale(SUP, NOW)).toBe(1)
    const [a] = await t.store.listOffers(SUP, ["A"])
    expect(a).toMatchObject({
      stock_stale: true,
      stock_state: "in_stock",
      stock_quantity: 4,
    })
    expect(t.inventory.level("var_A")).toBe(4)
    expect(await t.sync.markStale(SUP, NOW)).toBe(0)
    // Fresh evidence clears the flag.
    await t.run([
      stock("A", {
        quantity: 4,
        source_sequence: "2",
        observed_at: "2026-11-27T11:59:00Z",
      }),
    ])
    expect((await t.store.listOffers(SUP, ["A"]))[0].stock_stale).toBe(false)
  })

  it("uses the default of 1,440 minutes and needs a registered supplier", async () => {
    const t = linked()
    await t.run([stock("A", { observed_at: T0 })])
    expect(await t.sync.markStale(SUP, NOW)).toBe(0)
    expect(await t.sync.markStale(SUP, new Date("2026-11-28T10:00:01Z"))).toBe(
      1
    )
    await expect(t.sync.markStale("nobody", NOW)).rejects.toMatchObject({
      code: "supplier_not_found",
    })
  })
})
