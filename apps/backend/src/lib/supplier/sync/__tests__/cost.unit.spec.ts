import { changeBp, checkMoney, createCostSync, validateCost } from "../cost"
import type { SupplierSettings } from "../ports"
import {
  cost,
  FakeLinks,
  MemoryStore,
  NOW,
  SUP,
  supplier,
  suppliers,
  T0,
  FakeOwners,
} from "./fakes"

/** Supplier cost synchronisation (supplier-pipeline.md section 9; PROMPT-004 11.3). */

function setup(s: SupplierSettings = supplier()) {
  const store = new MemoryStore()
  const links = new FakeLinks().add("A").add("B").add("C")
  const owners = new FakeOwners()
  const sync = createCostSync({
    owners,
    store,
    links,
    suppliers: suppliers(s),
    now: () => NOW,
  })
  const run = (
    obs: ReturnType<typeof cost>[],
    opts: Record<string, unknown> = {}
  ) =>
    sync.applyCosts(SUP, obs, {
      run_id: "ssrun_1",
      complete_snapshot: false,
      ...opts,
    } as any)
  const offer = async (ext = "A") => (await store.listOffers(SUP, [ext]))[0]
  const alerts = () => [...store.alerts.values()]
  return { store, links, owners, sync, run, offer, alerts }
}

describe("cost ownership (contract v1.3, security M4)", () => {
  it("stores nothing for operator, seed or other suppliers' products", async () => {
    const t = setup()
    t.links.add("X").add("S").add("O").add("M")
    t.owners.owner.set("var_X", SUP) // operator import product `<id>:x`
    t.owners.owner.set("var_S", null) // seed or admin product
    t.owners.owner.set("var_O", "sup-other-supplier")
    t.owners.owner.set("var_M", "missing")
    const r = await t.run([
      cost("A", "100"),
      cost("X", "100"),
      cost("S", "100"),
      cost("O", "100"),
      cost("M", "100"),
    ])
    expect(r.map((x) => [x.external_variant_id, x.outcome, x.code])).toEqual([
      ["A", "applied", "first_cost"],
      ["X", "rejected", "not_owned"],
      ["S", "rejected", "not_owned"],
      ["O", "rejected", "not_owned"],
      ["M", "not_linked", "variant_missing"],
    ])
    expect(
      [...t.store.offers.values()].map((o) => o.external_variant_id)
    ).toEqual(["A"])
    expect(t.store.history).toHaveLength(1)
    expect(t.alerts()).toEqual([])
  })
})

describe("cost rules", () => {
  it("accepts only positive integer minor units in allowed currencies, never floats", () => {
    const eur = new Set(["EUR"])
    expect(checkMoney({ currency: "EUR", amount_minor: "995" }, eur)).toBeNull()
    expect(
      checkMoney({ currency: "EUR", amount_minor: "1000000000" }, eur)
    ).toBeNull()
    for (const amount_minor of [
      "0",
      "-1",
      "9.95",
      "1e3",
      "0995",
      " 995",
      "",
      "1000000001",
    ]) {
      expect(checkMoney({ currency: "EUR", amount_minor }, eur)).toBe(
        "invalid_amount"
      )
    }
    expect(checkMoney({ currency: "EUR", amount_minor: 995 }, eur)).toBe(
      "invalid_amount"
    )
    expect(checkMoney({ currency: "USD", amount_minor: "1" }, eur)).toBe(
      "invalid_currency"
    )
    expect(checkMoney({ currency: "eur", amount_minor: "1" }, eur)).toBe(
      "invalid_currency"
    )
    expect(checkMoney(null, eur)).toBe("invalid_amount")
    expect(
      checkMoney(
        { currency: "JPY", amount_minor: "10000001" },
        new Set(["JPY"])
      )
    ).toBe("invalid_amount")
  })

  it("computes integer basis points, truncated toward zero", () => {
    expect(changeBp("1000", "1100")).toBe("1000")
    expect(changeBp("1000", "900")).toBe("-1000")
    expect(changeBp("3", "4")).toBe("3333")
    expect(changeBp("3", "2")).toBe("-3333")
    expect(changeBp("1", "1000000000")).toBe("9999999990000")
  })

  it("validates the whole observation", () => {
    const s = supplier()
    const v = (o: object) =>
      validateCost(s, { ...cost("A", "100"), ...o } as any)
    expect(v({ supplier_id: "x" })).toEqual({
      ok: false,
      code: "supplier_mismatch",
    })
    expect(v({ external_variant_id: "" })).toEqual({
      ok: false,
      code: "invalid_identifier",
    })
    expect(v({ observed_at: "2026-11-27 10:00" })).toEqual({
      ok: false,
      code: "invalid_timestamp",
    })
    expect(v({ source_updated_at: "soon" })).toEqual({
      ok: false,
      code: "invalid_timestamp",
    })
    expect(v({ cost_includes_vat: "no" })).toEqual({
      ok: false,
      code: "invalid_vat_flag",
    })
    expect(v({ rrp: { currency: "EUR", amount_minor: "1.5" } })).toEqual({
      ok: false,
      code: "invalid_rrp",
    })
    expect(v({ rrp: { currency: "EUR", amount_minor: "1999" } })).toMatchObject(
      { ok: true }
    )
  })
})

describe("applyCosts", () => {
  it("stores a first cost separately, with one history row and no alert", async () => {
    const t = setup()
    const r = await t.run([
      cost("A", "995", { rrp: { currency: "EUR", amount_minor: "1999" } }),
      cost("X", "100"),
    ])
    expect(r).toEqual([
      { external_variant_id: "A", outcome: "applied", code: "first_cost" },
      { external_variant_id: "X", outcome: "not_linked" },
    ])
    expect(await t.offer()).toMatchObject({
      cost_currency: "EUR",
      cost_amount_minor: "995",
      cost_includes_vat: false,
      cost_status: "valid",
      rrp_amount_minor: "1999",
      cost_run_id: "ssrun_1",
    })
    expect(t.store.history).toHaveLength(1)
    expect(t.store.history[0]).toMatchObject({
      old_amount_minor: null,
      new_amount_minor: "995",
      change_bp: null,
      reason: "run",
    })
    expect(t.alerts()).toEqual([])
  })

  it("repeated identical observations write no history", async () => {
    const t = setup()
    await t.run([cost("A", "995")])
    expect(await t.run([cost("A", "995")])).toEqual([
      { external_variant_id: "A", outcome: "unchanged" },
    ])
    expect(
      await t.run([
        cost("A", "995", {
          source_sequence: "2",
          observed_at: "2026-11-27T11:00:00Z",
        }),
      ])
    ).toEqual([{ external_variant_id: "A", outcome: "unchanged" }])
    expect(t.store.history).toHaveLength(1)
    expect((await t.offer()).cost_observed_at).toBe("2026-11-27T11:00:00.000Z")
  })

  it("applies changes within the threshold with history and an increase/decrease alert", async () => {
    const t = setup()
    await t.run([cost("A", "1000"), cost("B", "1000")])
    const r = await t.run([
      cost("A", "1050", { source_sequence: "2" }),
      cost("B", "900", { source_sequence: "2" }),
    ])
    expect(r.map((x) => x.outcome)).toEqual(["applied", "applied"])
    expect(await t.offer("A")).toMatchObject({
      cost_amount_minor: "1050",
      previous_cost_amount_minor: "1000",
      previous_cost_currency: "EUR",
    })
    expect(t.store.history.slice(2).map((h) => h.change_bp)).toEqual([
      "500",
      "-1000",
    ])
    expect(
      t
        .alerts()
        .map((a) => [a.external_variant_id, a.type, a.change_bp, a.pending])
    ).toEqual([
      ["A", "cost_increase", "500", null],
      ["B", "cost_decrease", "-1000", null],
    ])
  })

  it("holds a change over the threshold as pending until an operator accepts it", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    const r = await t.run(
      [cost("A", "1200", { source_sequence: "2", run_id: "ssrun_2" })],
      { run_id: "ssrun_2" }
    )
    expect(r).toEqual([
      {
        external_variant_id: "A",
        outcome: "pending_review",
        code: "over_threshold",
      },
    ])
    expect((await t.offer()).cost_amount_minor).toBe("1000")
    const [alert] = t.alerts()
    expect(alert).toMatchObject({
      type: "cost_change_over_threshold",
      status: "open",
      change_bp: "2000",
      new_amount_minor: "1200",
    })
    expect(alert.pending).toMatchObject({
      amount_minor: "1200",
      currency: "EUR",
      run_id: "ssrun_2",
    })
    // Re-sent: still waiting, no second alert.
    expect(await t.run([cost("A", "1200", { source_sequence: "2" })])).toEqual([
      {
        external_variant_id: "A",
        outcome: "pending_review",
        code: "awaiting_review",
      },
    ])
    expect(t.alerts()).toHaveLength(1)
    expect(await t.sync.acknowledgeAlert(alert.id, "accept", "user_1")).toEqual(
      { alert_id: alert.id, resolution: "accepted", applied: true }
    )
    expect(await t.offer()).toMatchObject({
      cost_amount_minor: "1200",
      previous_cost_amount_minor: "1000",
    })
    expect(t.store.history[t.store.history.length - 1]).toMatchObject({
      reason: "accepted",
      change_bp: "2000",
      run_id: "ssrun_2",
    })
    expect(t.store.alerts.get(alert.id)).toMatchObject({
      status: "acknowledged",
      resolution: "accepted",
      acknowledged_by: "user_1",
    })
    await expect(
      t.sync.acknowledgeAlert(alert.id, "accept", "user_1")
    ).rejects.toMatchObject({ code: "alert_not_open" })
  })

  it("keeps the current cost when an operator rejects a pending change", async () => {
    const t = setup(supplier({ price_alert_threshold_bp: 100 }))
    await t.run([cost("A", "1000")])
    expect(
      (await t.run([cost("A", "1020", { source_sequence: "2" })]))[0].outcome
    ).toBe("pending_review")
    const [alert] = t.alerts()
    expect(
      await t.sync.acknowledgeAlert(alert.id, "reject", "user_1")
    ).toMatchObject({ resolution: "rejected", applied: false })
    expect((await t.offer()).cost_amount_minor).toBe("1000")
    expect(t.store.history).toHaveLength(1)
  })

  it("updates one pending alert with a newer suspicious change, and supersedes it on a normal one", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    await t.run([cost("A", "1500", { source_sequence: "2" })])
    await t.run([cost("A", "1600", { source_sequence: "3" })])
    expect(t.alerts()).toHaveLength(1)
    expect(t.alerts()[0].pending?.amount_minor).toBe("1600")
    // The supplier goes back to the current cost: the pending change is obsolete.
    expect(
      (await t.run([cost("A", "1000", { source_sequence: "4" })]))[0].outcome
    ).toBe("unchanged")
    expect(t.alerts()[0]).toMatchObject({
      status: "acknowledged",
      resolution: "superseded",
      acknowledged_by: "system",
    })
    expect((await t.offer()).cost_amount_minor).toBe("1000")
  })

  it("never accepts a pending change older than the current cost evidence", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    await t.run([cost("A", "1500", { source_sequence: "2" })])
    const [alert] = t.alerts()
    // Simulate newer evidence written by another path (e.g. a later run).
    t.store.offers.get(alert.offer_id)!.cost_source_sequence = "3"
    expect(
      await t.sync.acknowledgeAlert(alert.id, "accept", "user_1")
    ).toMatchObject({ resolution: "superseded", applied: false })
    expect((await t.offer()).cost_amount_minor).toBe("1000")
  })

  it("treats a currency change or a VAT basis change as suspicious", async () => {
    const t = setup(supplier({}, {}, ["EUR", "USD"]))
    await t.run([cost("A", "1000"), cost("B", "1000")])
    const r = await t.run([
      cost("A", "1000", {
        source_sequence: "2",
        cost: { currency: "USD", amount_minor: "1000" },
      }),
      cost("B", "1000", { source_sequence: "2", cost_includes_vat: true }),
    ])
    expect(r.map((x) => [x.outcome, x.code])).toEqual([
      ["pending_review", "currency_changed"],
      ["pending_review", "vat_basis_changed"],
    ])
    expect(t.alerts().map((a) => a.type)).toEqual([
      "currency_changed",
      "cost_change_over_threshold",
    ])
    expect((await t.offer("A")).cost_currency).toBe("EUR")
  })

  it("rejects invalid costs, keeps the current cost and raises one cost_invalid alert", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    for (const amount of ["12.50", "0", "-5", "1e5"]) {
      const r = await t.run([cost("A", amount, { source_sequence: "9" })])
      expect(r[0]).toMatchObject({
        outcome: "rejected",
        code: "invalid_amount",
      })
    }
    expect(
      (
        await t.run([
          cost("A", "100", { cost: { currency: "GBP", amount_minor: "100" } }),
        ])
      )[0].code
    ).toBe("invalid_currency")
    expect(await t.offer()).toMatchObject({
      cost_amount_minor: "1000",
      cost_status: "invalid",
    })
    expect(t.alerts().map((a) => a.type)).toEqual(["cost_invalid"])
    // A valid observation restores the status.
    await t.run([cost("A", "1000", { source_sequence: "10" })])
    expect((await t.offer()).cost_status).toBe("valid")
  })

  it("ignores older observations and resolves duplicates in one batch deterministically", async () => {
    const t = setup()
    await t.run([cost("A", "1000", { source_sequence: "5" })])
    expect(await t.run([cost("A", "990", { source_sequence: "4" })])).toEqual([
      { external_variant_id: "A", outcome: "stale_update" },
    ])
    const r = await t.run([
      cost("B", "700", { source_sequence: "1" }),
      cost("B", "720", { source_sequence: "2" }),
      cost("B", "720", { source_sequence: "2" }),
    ])
    expect(r.map((x) => [x.outcome, x.code])).toEqual([
      ["stale_update", "superseded_in_batch"],
      ["applied", "first_cost"],
      ["unchanged", "duplicate_in_batch"],
    ])
    expect(await t.run([cost("B", "730", { source_sequence: "2" })])).toEqual([
      {
        external_variant_id: "B",
        outcome: "unchanged",
        code: "order_key_equal_conflict",
      },
    ])
  })

  it("flags cost_missing only for complete snapshots of suppliers that declare them", async () => {
    const partial = setup()
    await partial.run([cost("A", "1000"), cost("B", "1000")])
    expect(
      await partial.run([cost("A", "1000")], { complete_snapshot: true })
    ).toHaveLength(1)
    expect((await partial.offer("B")).cost_status).toBe("valid")

    const t = setup(supplier({}, { prices_full_snapshot: true }))
    await t.run([cost("A", "1000"), cost("B", "1000")])
    const r = await t.run([cost("A", "1000", { source_sequence: "2" })], {
      complete_snapshot: true,
    })
    expect(r).toEqual([
      { external_variant_id: "A", outcome: "unchanged" },
      { external_variant_id: "B", outcome: "applied", code: "cost_missing" },
    ])
    expect(await t.offer("B")).toMatchObject({
      cost_status: "missing",
      cost_amount_minor: "1000",
    })
    expect(t.alerts().map((a) => a.type)).toEqual(["cost_missing"])
    expect(
      await t.run([cost("A", "1000", { source_sequence: "3" })], {
        complete_snapshot: true,
      })
    ).toHaveLength(1)
    expect(t.alerts()).toHaveLength(1)
  })

  it("an old complete snapshot after a newer update flags nothing (AG8-20)", async () => {
    const t = setup(
      supplier({ ordering: "feed_timestamp" }, { prices_full_snapshot: true })
    )
    const T1 = "2026-11-27T09:00:00Z"
    const T2 = "2026-11-27T10:00:00Z"
    await t.run([cost("A", "1000"), cost("B", "1000")], {
      feed_generated_at: T2,
    })
    const r = await t.run([cost("A", "990")], {
      complete_snapshot: true,
      feed_generated_at: T1,
    })
    expect(r).toEqual([{ external_variant_id: "A", outcome: "stale_update" }])
    expect((await t.offer("B")).cost_status).toBe("valid")
    expect(t.alerts()).toEqual([])
    // A newer snapshot still flags the absent offer.
    const T3 = "2026-11-27T11:00:00Z"
    const r3 = await t.run([cost("A", "1000")], {
      complete_snapshot: true,
      feed_generated_at: T3,
    })
    expect(r3[1]).toEqual({
      external_variant_id: "B",
      outcome: "applied",
      code: "cost_missing",
    })
  })

  it("fails an empty feed, needs a registered supplier and reports failed writes", async () => {
    const t = setup()
    await expect(t.run([])).rejects.toMatchObject({ code: "empty_feed" })
    expect(await setup(supplier({ empty_feed_valid: true })).run([])).toEqual(
      []
    )
    await expect(
      createCostSync({
        owners: new FakeOwners(),
        store: new MemoryStore(),
        links: new FakeLinks(),
        suppliers: suppliers(null),
      }).applyCosts(SUP, [cost("A", "1")], {
        run_id: "r",
        complete_snapshot: false,
      })
    ).rejects.toMatchObject({ code: "supplier_not_found" })
    await t.run([cost("A", "1000"), cost("B", "1000")])
    t.store.failCommitFor.add("A")
    const r = await t.run([
      cost("A", "1010", { source_sequence: "2" }),
      cost("B", "1010", { source_sequence: "2" }),
    ])
    expect(r.map((x) => [x.outcome, x.code])).toEqual([
      ["failed", "offer_write_failed"],
      ["applied", undefined],
    ])
    expect(
      t.store.history.filter((h) => h.external_variant_id === "A")
    ).toHaveLength(1)
  })

  it("supports timestamp and arrival ordering", async () => {
    const ts = setup(supplier({ ordering: "source_timestamp" }))
    await ts.run([
      cost("A", "1000", { source_updated_at: "2026-11-27T09:00:00Z" }),
    ])
    expect(
      (
        await ts.run([
          cost("A", "1010", { source_updated_at: "2026-11-27T08:00:00Z" }),
        ])
      )[0].outcome
    ).toBe("stale_update")
    expect((await ts.run([cost("A", "1010")]))[0].code).toBe(
      "ordering_key_missing"
    )
    const arr = setup(supplier({ ordering: "arrival" }))
    await arr.run([cost("A", "1000")], {
      run_started_at: "2026-11-27T11:00:00Z",
    })
    expect(
      (
        await arr.run([cost("A", "1010")], {
          run_started_at: "2026-11-27T10:00:00Z",
        })
      )[0].code
    ).toBe("stale_run")
  })
})

describe("review fixes", () => {
  it("alerts on cumulative drift under the threshold (AG8-22)", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    const steps = ["1049", "1098", "1150"]
    const outcomes: unknown[] = []
    for (const [i, a] of steps.entries()) {
      const r = await t.run([cost("A", a, { source_sequence: String(i + 2) })])
      outcomes.push([r[0].outcome, r[0].code])
    }
    expect(outcomes).toEqual([
      ["applied", undefined],
      ["applied", undefined],
      ["pending_review", "cumulative_drift"],
    ])
    expect((await t.offer()).cost_amount_minor).toBe("1098")
    const pending = t.alerts().find((a) => a.pending)!
    expect(pending).toMatchObject({
      change_bp: "1500",
      code: "cumulative_drift",
    })
    await t.sync.acknowledgeAlert(pending.id, "accept", "user_1")
    expect(await t.offer()).toMatchObject({
      cost_amount_minor: "1150",
      cost_baseline_amount_minor: "1150",
    })
    // The accepted cost is the new baseline: a small step applies again.
    const r = await t.run([cost("A", "1200", { source_sequence: "9" })])
    expect(r[0].outcome).toBe("applied")
  })

  it("never rolls back a cost applied between reading and accepting (M3)", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    await t.run([cost("A", "1500", { source_sequence: "2" })])
    const [alert] = t.alerts()
    const historyBefore = t.store.history.length
    // A cost run commits a newer cost right after the operator's read.
    let once = true
    t.store.beforeAcknowledge = () => {
      if (!once) return
      once = false
      const o = t.store.offers.get(alert.offer_id)!
      Object.assign(o, { cost_amount_minor: "1010", cost_source_sequence: "3" })
    }
    expect(await t.sync.acknowledgeAlert(alert.id, "accept", "user_1")).toEqual(
      {
        alert_id: alert.id,
        resolution: "superseded",
        applied: false,
      }
    )
    expect((await t.offer()).cost_amount_minor).toBe("1010")
    expect(t.store.history).toHaveLength(historyBefore)
  })

  it("a double accept writes exactly one history row and then refuses (M3)", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    await t.run([cost("A", "1500", { source_sequence: "2" })])
    const [alert] = t.alerts()
    const results = await Promise.allSettled([
      t.sync.acknowledgeAlert(alert.id, "accept", "user_1"),
      t.sync.acknowledgeAlert(alert.id, "accept", "user_2"),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ])
    const failed = results.find(
      (r) => r.status === "rejected"
    ) as PromiseRejectedResult
    expect(failed.reason).toMatchObject({ code: "alert_not_open" })
    expect(t.store.history.filter((h) => h.reason === "accepted")).toHaveLength(
      1
    )
    expect(t.store.acknowledges).toBe(1)
  })

  it("requires an actor id", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    await t.run([cost("A", "1050", { source_sequence: "2" })])
    const [alert] = t.alerts()
    for (const actor of ["", "   ", "x".repeat(201), undefined as any]) {
      await expect(
        t.sync.acknowledgeAlert(alert.id, "accept", actor)
      ).rejects.toMatchObject({
        code: "invalid_actor",
      })
    }
  })

  it("a run never re-opens or overwrites an alert an operator closed", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    await t.run([cost("A", "1500", { source_sequence: "2" })])
    const [alert] = t.alerts()
    await t.sync.acknowledgeAlert(alert.id, "reject", "user_1")
    // A newer normal observation would supersede an open pending alert.
    await t.run([cost("A", "1000", { source_sequence: "3" })])
    expect(t.store.alerts.get(alert.id)).toMatchObject({
      status: "acknowledged",
      resolution: "rejected",
    })
  })
})

describe("markStale and acknowledge", () => {
  it("flags stale costs once and keeps the cost", async () => {
    const t = setup(supplier({ cost_max_age_minutes: 60 }))
    await t.run([
      cost("A", "1000"),
      cost("B", "1000", { observed_at: "2026-11-27T11:30:00Z" }),
    ])
    expect(await t.sync.markStale(SUP, NOW)).toBe(1)
    expect(await t.offer("A")).toMatchObject({
      cost_status: "stale",
      cost_amount_minor: "1000",
    })
    expect(t.alerts().map((a) => a.type)).toEqual(["cost_stale"])
    expect(await t.sync.markStale(SUP, NOW)).toBe(0)
    const d = setup()
    await d.run([cost("A", "1000", { observed_at: T0 })])
    expect(await d.sync.markStale(SUP, new Date("2026-12-04T10:00:01Z"))).toBe(
      1
    )
  })

  it("acknowledges informational alerts as noted and refuses bad input", async () => {
    const t = setup()
    await t.run([cost("A", "1000")])
    await t.run([cost("A", "1010", { source_sequence: "2" })])
    const [info] = t.alerts()
    expect(await t.sync.acknowledgeAlert(info.id, "accept", "user_1")).toEqual({
      alert_id: info.id,
      resolution: "noted",
      applied: false,
    })
    await expect(
      t.sync.acknowledgeAlert("spalert_none", "accept", "u")
    ).rejects.toMatchObject({ code: "alert_not_found" })
    await expect(
      t.sync.acknowledgeAlert(info.id, "maybe" as any, "u")
    ).rejects.toMatchObject({ code: "invalid_decision" })
  })
})
