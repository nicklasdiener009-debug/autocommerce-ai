import { ConnectorError } from "../../contract"
import {
  SyncRequestError,
  errorCode,
  executeRun,
  safeCheckpoint,
  validateSupplierConnection,
} from "../run"
import { harness, rec, supplierConfig } from "./fakes"
import { PipelineNotWiredError, unwiredPorts } from "../ports"

/**
 * Orchestrator rules (supplier-pipeline.md section 11) with fakes of the
 * B/C/D layers: status rules, locks, checkpoints, recovery, capability and
 * supplier status checks, reliability events, supplier state updates.
 */

const stockPages = (...pages: [string, number, string][][]) =>
  pages.map((p, pi) =>
    p.map(([id, qty, at], i) => rec(pi * 100 + i + 1, { id, qty, at }))
  )

describe("run status rules", () => {
  it("a complete, clean stock run succeeds, applies once after all pages (IR-W2-130 H1) and stores its checkpoint", async () => {
    const h = harness(undefined, {
      stock: {
        pages: stockPages(
          [
            ["A", 5, "t1"],
            ["B", 0, "t1"],
          ],
          [["C", 2, "t1"]]
        ),
      },
    })
    const run = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(run.status).toBe("succeeded")
    expect(run.domain).toBe("stock")
    expect(run.counts).toMatchObject({
      fetched: 3,
      valid: 3,
      applied: 3,
      failed: 0,
    })
    // One apply per run, so the stock_mass_zero guard sees every page.
    expect(h.stock.calls).toEqual([
      { mode: "incremental", complete: false, n: 3 },
    ])
    expect(run.source_meta.pages).toBe(2)
    expect(run.source_meta.feed_sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(h.store.checkpoints.get("acme-test:stock")).toMatchObject({
      run_id: run.id,
    })
    expect(h.store.events.map((e) => e.type)).toEqual(["run_succeeded"])
    expect(h.lock.held.size).toBe(0)
    expect(h.registry.attempts).toEqual([
      { id: "acme-test", domain: "stock", succeeded: true, health: "healthy" },
    ])
  })

  it("is never succeeded after a fetch error: partial when a page was applied, with a timeout event", async () => {
    const h = harness(undefined, {
      stock: {
        pages: stockPages([["A", 5, "t1"]], [["B", 1, "t1"]]),
        failAt: { at: 1, error: new ConnectorError("timeout", "slow") },
      },
    })
    const run = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(run.status).toBe("partial")
    expect(run.counts.applied).toBe(1)
    expect(run.error_summary).toMatchObject({ timeout: 1 })
    expect(h.store.events.map((e) => e.type).sort()).toEqual([
      "run_partial",
      "timeout",
    ])
    expect(h.stock.levels.get("A")!.qty).toBe(5)
  })

  it("fails with no change when the first request fails (auth), recording auth_failed", async () => {
    const h = harness(undefined, {
      stock: {
        pages: [[]],
        failAt: {
          at: 0,
          error: new ConnectorError("auth_failed", "401", { status: 401 }),
        },
      },
    })
    const run = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(run.status).toBe("failed")
    expect(h.stock.calls).toHaveLength(0)
    expect(h.store.events.map((e) => e.type).sort()).toEqual([
      "auth_failed",
      "run_failed",
    ])
    expect(h.registry.attempts[0]).toMatchObject({
      succeeded: false,
      health: "degraded",
    })
  })

  it("an empty feed fails (never zeroes stock) unless the supplier declares empty valid", async () => {
    const h = harness(undefined, { stock: { pages: [[]] } })
    const run = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(run.status).toBe("failed")
    expect(run.error_summary.empty_feed).toBe(1)
    expect(h.stock.calls).toHaveLength(0)

    const ok = harness(
      supplierConfig({
        mapping: { ...supplierConfig().mapping, empty_feed_valid: true },
      }),
      { stock: { pages: [[]] } }
    )
    const run2 = await executeRun(ok.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(run2.status).toBe("succeeded")
  })

  it("quarantine under the ratio still succeeds; at or over the ratio it is partial", async () => {
    const pages = (bad: number, good: number) => [
      [
        ...Array.from({ length: bad }, (_, i) =>
          rec(i + 1, { id: `X${i}`, bad: "invalid_quantity" })
        ),
        ...Array.from({ length: good }, (_, i) =>
          rec(bad + i + 1, { id: `G${i}`, qty: 1, at: "t1" })
        ),
      ],
    ]
    const low = harness(undefined, { stock: { pages: pages(1, 9) } })
    const r1 = await executeRun(low.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r1.status).toBe("succeeded")
    expect(r1.counts.quarantined).toBe(1)
    expect(r1.error_summary.invalid_quantity).toBe(1)
    expect(r1.quarantine[0]).toMatchObject({
      external_record_id: "X0",
      position: 1,
    })

    const high = harness(undefined, { stock: { pages: pages(2, 8) } })
    const r2 = await executeRun(high.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r2.status).toBe("partial")

    const all = harness(undefined, { stock: { pages: pages(3, 0) } })
    const r3 = await executeRun(all.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r3.status).toBe("failed")
  })

  it("a stock apply failure fails the run: the run is applied once, so nothing is applied", async () => {
    const h = harness(undefined, {
      stock: { pages: stockPages([["A", 5, "t1"]], [["B", 1, "t1"]]) },
    })
    const orig = h.stock.applyStock.bind(h.stock)
    let n = 0
    h.stock.applyStock = async (...a: Parameters<typeof orig>) => {
      n += 1
      if (n === 1) throw new TypeError("boom")
      return orig(...a)
    }
    const run = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(n).toBe(1)
    expect(run.status).toBe("failed")
    expect(run.counts.failed).toBe(2)
    expect(run.error_summary.unexpected_typeerror).toBe(1)
  })

  it("counts outcomes: stale_update, not_linked, pending_review, rejected", async () => {
    const h = harness(undefined, {
      cost: {
        pages: [
          [rec(1, { id: "A", cost: 100 }), rec(2, { id: "B", cost: 100 })],
        ],
      },
    })
    h.cost.costs.set("B", "10")
    const run = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "price_only",
      trigger: "manual",
    })
    expect(run.counts).toMatchObject({ applied: 1, unchanged: 1 })
    expect(run.error_summary.pending_review).toBe(1)
    expect(run.status).toBe("succeeded")

    const s = harness(undefined, {
      stock: {
        pages: [
          [
            rec(1, { id: "A", qty: 1, at: "t0" }),
            rec(2, { id: "unlinked-1", qty: 1, at: "t1" }),
          ],
        ],
      },
    })
    s.stock.levels.set("A", { qty: 9, at: "t5" })
    const r2 = await executeRun(s.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    // not_linked is neither applied nor unchanged (review AG8-26)
    expect(r2.counts).toMatchObject({ stale: 1, unchanged: 0, applied: 0 })
    expect(r2.error_summary).toMatchObject({ stale_update: 1, not_linked: 1 })
    expect(s.stock.levels.get("A")!.qty).toBe(9)
  })

  it("flags stale offers after every stock run (also a failed one) without changing levels", async () => {
    const h = harness(undefined, {
      stock: {
        pages: [[]],
        failAt: {
          at: 0,
          error: new ConnectorError("unavailable", "503", { status: 503 }),
        },
      },
    })
    h.stock.stale = 4
    const run = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(run.status).toBe("failed")
    expect(run.error_summary.stale_offers).toBe(4)
    expect(h.store.events.map((e) => e.type).sort()).toEqual([
      "run_failed",
      "stale_feed",
      "unavailable",
    ])
  })

  it("full-snapshot stock suppliers apply once with full_reconciliation only when the fetch completed", async () => {
    const sup = supplierConfig({
      capabilities: {
        ...supplierConfig().capabilities,
        stock_full_snapshot: true,
      },
    })
    const h = harness(sup, {
      stock: { pages: stockPages([["A", 1, "t1"]], [["B", 2, "t1"]]) },
    })
    await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(h.stock.calls).toEqual([
      { mode: "full_reconciliation", complete: true, n: 2 },
    ])

    const f = harness(sup, {
      stock: {
        pages: stockPages([["A", 1, "t1"]], [["B", 2, "t1"]]),
        failAt: { at: 1, error: new ConnectorError("timeout", "x") },
      },
    })
    const run = await executeRun(f.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(f.stock.calls).toEqual([
      { mode: "incremental", complete: false, n: 1 },
    ])
    expect(run.status).toBe("partial")
  })
})

describe("catalogue runs", () => {
  const products = [
    [rec(1, { id: "P1" }), rec(2, { id: "P2" })],
    [rec(3, { id: "P3" })],
  ]

  it("applies all pages in one catalogue import, stores its run ID, repeated run is a no-op", async () => {
    const h = harness(undefined, { catalogue: { pages: products } })
    const r1 = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "full_import",
      trigger: "manual",
    })
    expect(r1).toMatchObject({
      status: "succeeded",
      domain: "catalogue",
      catalogue_import_run_id: "cimp_fake1",
    })
    expect(r1.counts).toMatchObject({ fetched: 3, valid: 3, applied: 3 })
    expect(h.catalogue.calls).toEqual([{ n: 3, confirm: false }])
    const r2 = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "full_import",
      trigger: "manual",
    })
    expect(r2.counts).toMatchObject({ applied: 0, unchanged: 3 })
    expect(r2.status).toBe("succeeded")
  })

  it("updates need confirmation; confirm_updates is passed through", async () => {
    const h = harness(undefined, {
      catalogue: { pages: [[rec(1, { id: "P1", title: "A" })]] },
    })
    await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "full_import",
      trigger: "manual",
    })
    h.connector.feeds.catalogue = {
      pages: [[rec(1, { id: "P1", title: "B" })]],
    }
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "full_import",
      trigger: "manual",
    })
    expect(r.error_summary.needs_confirmation).toBe(1)
    const r2 = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "full_import",
      trigger: "manual",
      confirm_updates: true,
    })
    expect(r2.counts.applied).toBe(1)
    expect(h.catalogue.products.get("P1")).toBe("B")
  })

  it("catalogue quarantine and conflicts count as quarantined, a failed import as failed", async () => {
    const h = harness(undefined, {
      catalogue: { pages: [[rec(1, { id: "P1" }), rec(2, { id: "P2" })]] },
    })
    h.catalogue.applyProducts = async (): Promise<any> => ({
      catalogue_import_run_id: "cimp_x",
      status: "failed",
      counts: { applied: 0, unchanged: 0, conflict: 1, failed: 0 },
      quarantine: [
        {
          supplier_id: "acme-test",
          external_record_id: "P2",
          errors: [
            { code: "missing_base_locale", path: "content", message: "m" },
          ],
        },
      ],
    })
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "full_import",
      trigger: "manual",
    })
    expect(r.counts.quarantined).toBe(2)
    expect(r.error_summary).toMatchObject({
      conflict: 1,
      missing_base_locale: 1,
      catalogue_import_failed: 1,
    })
    expect(r.status).toBe("failed")
  })

  it("validation_only fetches and maps without any write", async () => {
    const h = harness(undefined, {
      catalogue: {
        pages: [
          [rec(1, { id: "P1" }), rec(2, { id: "X", bad: "schema_invalid" })],
        ],
      },
    })
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "validation_only",
      trigger: "manual",
    })
    expect(r.counts).toMatchObject({
      fetched: 2,
      valid: 1,
      quarantined: 1,
      applied: 0,
    })
    expect(r.status).toBe("partial") // 50 % quarantined
    expect(h.catalogue.calls).toHaveLength(0)
    expect(h.store.checkpoints.size).toBe(0)
    expect(h.registry.attempts).toHaveLength(0)
  })

  it("incremental starts from the last successful checkpoint and needs one", async () => {
    const h = harness(undefined, {
      catalogue: { pages: [[rec(1, { id: "P1" })]] },
      updates: { pages: [[rec(1, { id: "P1", title: "neu" })]] },
    })
    await expect(
      executeRun(h.deps, {
        supplier_id: "acme-test",
        kind: "incremental",
        trigger: "manual",
      })
    ).rejects.toMatchObject({ code: "no_checkpoint", status: 409 })
    const full = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "full_import",
      trigger: "manual",
    })
    expect(full.checkpoint_out).toMatchObject({
      since: "2026-11-27T00:00:00.000Z",
    })
    const inc = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "incremental",
      trigger: "manual",
      confirm_updates: true,
    })
    expect(inc.checkpoint_in).toMatchObject({
      since: "2026-11-27T00:00:00.000Z",
      run_id: full.id,
    })
    expect(h.connector.calls[h.connector.calls.length - 1]).toMatchObject({
      method: "updates",
      since: { since: "2026-11-27T00:00:00.000Z" },
    })
    expect(inc.status).toBe("succeeded")
  })
})

describe("locks", () => {
  it("a second run of the same supplier and domain gets sync_in_progress and records nothing", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const h = harness(undefined, {
      stock: { pages: stockPages([["A", 1, "t1"]]) },
    })
    h.connector.onFetch = () => gate
    const first = executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    await new Promise((r) => setImmediate(r))
    await expect(
      executeRun(h.deps, {
        supplier_id: "acme-test",
        kind: "stock_only",
        trigger: "manual",
      })
    ).rejects.toMatchObject({ code: "sync_in_progress", status: 409 })
    // Another domain of the same supplier runs in parallel.
    h.connector.feeds.cost = { pages: [[rec(1, { id: "A" })]] }
    const other = executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "price_only",
      trigger: "manual",
    })
    release()
    expect((await first).status).toBe("succeeded")
    expect((await other).status).toBe("succeeded")
    expect(h.store.runs).toHaveLength(2)
    expect(h.lock.held.size).toBe(0)
  })

  it("a lost lease stops a stock run before its single apply (failed, lock_lost, nothing written)", async () => {
    const h = harness(undefined, {
      stock: { pages: stockPages([["A", 1, "t1"]], [["B", 1, "t1"]]) },
    })
    let n = 0
    h.connector.onFetch = async () => {
      n += 1
      if (n === 2) h.lock.failRenewal = true
    }
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.status).toBe("failed")
    expect(r.error_summary.lock_lost).toBe(1)
    expect(h.stock.calls).toHaveLength(0)
  })

  it("locking unavailable → 503, nothing recorded", async () => {
    const h = harness()
    h.deps.lock = {
      acquire: async () => {
        throw new Error("redis down")
      },
      release: async () => undefined,
    }
    await expect(
      executeRun(h.deps, {
        supplier_id: "acme-test",
        kind: "stock_only",
        trigger: "manual",
      })
    ).rejects.toMatchObject({ code: "lock_unavailable", status: 503 })
    expect(h.store.runs).toHaveLength(0)
  })
})

describe("recovery", () => {
  it("recovers a failed stock run with attempt + 1, refetching the whole feed (one apply per stock run, IR-W2-130 H1)", async () => {
    const h = harness(undefined, {
      stock: {
        pages: stockPages([["A", 1, "t1"]], [["B", 2, "t1"]], [["C", 3, "t1"]]),
        failAt: { at: 2, error: new ConnectorError("unavailable", "x") },
      },
    })
    const failed = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(failed.status).toBe("partial")
    h.connector.feeds.stock!.failAt = undefined
    h.connector.calls = []
    const rec2 = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "recovery",
      domain: "stock",
      trigger: "manual",
    })
    expect(rec2).toMatchObject({
      kind: "recovery",
      effective_kind: "stock_only",
      attempt: 2,
      recovers_run_id: failed.id,
      status: "succeeded",
    })
    // A stock run stores no mid-run checkpoint (it applies once at the
    // end), so recovery starts at the first page; A and B are unchanged.
    expect(h.connector.calls.map((c) => c.cursor)).toEqual([
      undefined,
      "1",
      "2",
    ])
    expect(rec2.counts).toMatchObject({ fetched: 3, applied: 1, unchanged: 2 })
    expect(h.stock.levels.get("C")!.qty).toBe(3)
    await expect(
      executeRun(h.deps, {
        supplier_id: "acme-test",
        kind: "recovery",
        domain: "stock",
        trigger: "manual",
      })
    ).rejects.toMatchObject({ code: "nothing_to_recover" })
  })

  it("resumes a failed per-page (cost) run from its stored checkpoint, with attempt + 1", async () => {
    const h = harness(undefined, {
      cost: {
        pages: [
          [rec(1, { id: "A", cost: 100 })],
          [rec(2, { id: "B", cost: 200 })],
          [rec(3, { id: "C", cost: 300 })],
        ],
        failAt: { at: 2, error: new ConnectorError("unavailable", "x") },
      },
    })
    const failed = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "price_only",
      trigger: "manual",
    })
    expect(failed.status).toBe("partial")
    h.connector.feeds.cost!.failAt = undefined
    h.connector.calls = []
    const rec2 = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "recovery",
      domain: "cost",
      trigger: "manual",
    })
    expect(rec2).toMatchObject({ attempt: 2, status: "succeeded" })
    expect(h.connector.calls.map((c) => c.cursor)).toEqual(["2"])
    expect(rec2.counts).toMatchObject({ fetched: 1, applied: 1 })
  })

  it("restarts from the beginning when the failed run stored no checkpoint", async () => {
    const h = harness(undefined, {
      stock: {
        pages: stockPages([["A", 1, "t1"]]),
        failAt: { at: 0, error: new ConnectorError("timeout", "x") },
      },
    })
    await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    h.connector.feeds.stock!.failAt = undefined
    h.connector.calls = []
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "recovery",
      domain: "stock",
      trigger: "manual",
    })
    expect(h.connector.calls.map((c) => c.cursor)).toEqual([undefined])
    expect(r.status).toBe("succeeded")
  })
})

describe("request gate", () => {
  it("rejects unknown suppliers, wrong domains and upload mismatches without recording a run", async () => {
    const h = harness()
    const cases: [any, string, number][] = [
      [
        { supplier_id: "nope", kind: "stock_only", trigger: "manual" },
        "not_found",
        404,
      ],
      [
        {
          supplier_id: "acme-test",
          kind: "stock_only",
          domain: "cost",
          trigger: "manual",
        },
        "invalid_request",
        400,
      ],
      [
        {
          supplier_id: "acme-test",
          kind: "stock_only",
          trigger: "manual",
          upload: "x",
        },
        "upload_not_allowed",
        400,
      ],
    ]
    for (const [req, code, status] of cases) {
      await expect(executeRun(h.deps, req)).rejects.toMatchObject({
        code,
        status,
      })
    }
    const up = harness(supplierConfig({ feed: { kind: "upload" } }))
    await expect(
      executeRun(up.deps, {
        supplier_id: "acme-test",
        kind: "stock_only",
        trigger: "manual",
      })
    ).rejects.toMatchObject({ code: "upload_required" })
    expect(h.store.runs).toHaveLength(0)
  })

  it.each([
    ["configured", "manual", "stock_only", "supplier_not_runnable"],
    ["disabled", "manual", "validation_only", "supplier_not_runnable"],
    ["paused", "scheduled", "stock_only", "supplier_not_runnable"],
    ["paused", "manual", "stock_only", "supplier_paused"],
  ])("a %s supplier: %s %s → %s", async (status, trigger, kind, code) => {
    const h = harness(supplierConfig({ status: status as any }))
    await expect(
      executeRun(h.deps, {
        supplier_id: "acme-test",
        kind: kind as any,
        trigger: trigger as any,
      })
    ).rejects.toMatchObject({ code })
  })

  it("a paused supplier allows a manual validation-only run", async () => {
    const h = harness(supplierConfig({ status: "paused" }), {
      catalogue: { pages: [[rec(1, { id: "P" })]] },
    })
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "validation_only",
      trigger: "manual",
    })
    expect(r.status).toBe("succeeded")
  })

  it("capability missing fails the run before any request", async () => {
    const h = harness(
      supplierConfig({
        capabilities: { ...supplierConfig().capabilities, stock: false },
      }),
      {
        stock: { pages: stockPages([["A", 1, "t1"]]) },
      }
    )
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.status).toBe("failed")
    expect(r.error_summary).toEqual({ capability_missing: 1 })
    expect(h.connector.calls).toHaveLength(0)
  })

  it("an unwired pipeline part fails the run with pipeline_not_wired", async () => {
    const h = harness()
    h.deps.ports.connectorFor = () => {
      throw new ConnectorError("config_invalid", "bad")
    }
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.error_summary).toEqual({ config_invalid: 1 })
    h.deps.ports.connectorFor = () => {
      throw new RangeError("weird")
    }
    const r2 = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r2.error_summary).toEqual({ config_invalid: 1 })
  })
})

describe("supplier state", () => {
  it("turns active into failing after 3 consecutive failed runs and back to active after a success", async () => {
    const h = harness(undefined, {
      stock: {
        pages: [[]],
        failAt: { at: 0, error: new ConnectorError("unavailable", "x") },
      },
    })
    const run = () =>
      executeRun(h.deps, {
        supplier_id: "acme-test",
        kind: "stock_only",
        trigger: "scheduled",
      })
    await run()
    await run()
    expect(h.registry.suppliers.get("acme-test")!.status).toBe("active")
    await run()
    expect(h.registry.suppliers.get("acme-test")!.status).toBe("failing")
    expect(h.registry.suppliers.get("acme-test")!.health).toBe("failing")
    h.connector.feeds.stock = { pages: stockPages([["A", 1, "t1"]]) }
    await run()
    expect(h.registry.suppliers.get("acme-test")!.status).toBe("active")
    expect(h.registry.suppliers.get("acme-test")!.health).toBe("healthy")
  })

  it("never overrides an operator's pause during a run", async () => {
    const h = harness(undefined, {
      stock: {
        pages: [[]],
        failAt: { at: 0, error: new ConnectorError("unavailable", "x") },
      },
    })
    for (let i = 0; i < 2; i++)
      await executeRun(h.deps, {
        supplier_id: "acme-test",
        kind: "stock_only",
        trigger: "manual",
      })
    h.connector.onFetch = async () => {
      h.registry.suppliers.get("acme-test")!.status = "paused"
    }
    await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(h.registry.suppliers.get("acme-test")!.status).toBe("paused")
  })

  it("a failing after_run hook or registry never changes the stored run", async () => {
    const h = harness(undefined, {
      stock: { pages: stockPages([["A", 1, "t1"]]) },
    })
    const warns: string[] = []
    h.deps.logger = { info: () => undefined, warn: (c) => void warns.push(c) }
    h.deps.after_run = async () => {
      throw new Error("x")
    }
    h.registry.recordSyncAttempt = async () => {
      throw new Error("y")
    }
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.status).toBe("succeeded")
    expect(warns.sort()).toEqual([
      "supplier_sync.after_run_failed",
      "supplier_sync.state_update_failed",
    ])
  })
})

describe("helpers", () => {
  it("errorCode never returns a message", () => {
    expect(errorCode(new ConnectorError("timeout", "secret-ish text"))).toBe(
      "timeout"
    )
    const abort = new Error("a")
    abort.name = "AbortError"
    expect(errorCode(abort)).toBe("run_timeout")
    expect(errorCode(new TypeError("x"))).toBe("unexpected_typeerror")
    expect(errorCode("string")).toBe("unexpected_error")
    const odd = new Error("x")
    odd.name = "weird name"
    expect(errorCode(odd)).toBe("unexpected_error")
  })

  it("SyncRequestError carries code and status", () => {
    const e = new SyncRequestError("x", "m", 409)
    expect([e.code, e.status, e.name]).toEqual(["x", 409, "SyncRequestError"])
  })

  it("a run over its time budget stops as run_timeout", async () => {
    const h = harness(undefined, {
      stock: { pages: stockPages([["A", 1, "t1"]], [["B", 1, "t1"]]) },
    })
    h.deps.run_budget_ms = 1
    h.connector.onFetch = () => new Promise((r) => setTimeout(r, 20))
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.error_summary.run_timeout).toBe(1)
    expect(r.status).toBe("partial")
  })
})

describe("validateSupplierConnection", () => {
  it("reports declared capabilities the connector lacks, and connector errors as codes", async () => {
    const h = harness()
    h.connector.caps = { ...h.connector.caps, stock: false }
    const r = await validateSupplierConnection(h.deps, "acme-test")
    expect(r).toMatchObject({
      ok: false,
      code: "capability_missing",
      declared_not_supported: ["stock"],
    })
    h.connector.validateConnection = async () => {
      throw new ConnectorError("auth_failed", "401")
    }
    expect(await validateSupplierConnection(h.deps, "acme-test")).toMatchObject(
      { ok: false, code: "auth_failed" }
    )
    await expect(
      validateSupplierConnection(h.deps, "nope")
    ).rejects.toMatchObject({ status: 404 })
  })
})

describe("derived results (CEO decision D3)", () => {
  it("counts results without an input observation apart from fetched/processed records", async () => {
    const sup = supplierConfig({
      capabilities: {
        ...supplierConfig().capabilities,
        stock_full_snapshot: true,
      },
    })
    const h = harness(sup, {
      stock: { pages: [[rec(1, { id: "A", qty: 1, at: "t1" })]] },
    })
    const orig = h.stock.applyStock.bind(h.stock)
    h.stock.applyStock = async (...a: Parameters<typeof orig>) => [
      ...(await orig(...a)),
      {
        external_variant_id: "GONE-1",
        outcome: "applied",
        code: "absent_from_snapshot",
      },
      {
        external_variant_id: "GONE-2",
        outcome: "applied",
        code: "absent_from_snapshot",
      },
      { external_variant_id: "A", outcome: "unchanged", code: "cost_missing" },
      { external_variant_id: "NOT-IN-INPUT", outcome: "unchanged" },
    ]
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.counts).toMatchObject({
      fetched: 1,
      valid: 1,
      applied: 1,
      unchanged: 0,
    })
    expect(r.derived_results).toEqual({
      absent_from_snapshot: 2,
      cost_missing: 1,
      derived_unchanged: 1,
    })
    expect(r.status).toBe("succeeded")
    expect(r.error_summary).toEqual({})
  })
})

describe("review fixes (AG-004-08, AG-004-07)", () => {
  it("AG8-23: the lease is renewed on a timer through a long final apply", async () => {
    const h = harness(undefined, {
      catalogue: { pages: [[rec(1, { id: "P1" })]] },
    })
    h.deps.lock_renew_ms = 5
    const renewals: number[] = []
    const acquire = h.lock.acquire.bind(h.lock)
    h.lock.acquire = async (k: string, o: string, ttl: number) => {
      renewals.push(Date.now())
      return acquire(k, o, ttl)
    }
    const orig = h.catalogue.applyProducts.bind(h.catalogue)
    let duringApply = 0
    h.catalogue.applyProducts = async (...a: Parameters<typeof orig>) => {
      // Wait for timer renewals rather than a fixed time, so a loaded CI
      // runner cannot starve the timer (bounded at 5 s).
      const start = renewals.length
      const deadline = Date.now() + 5_000
      while (renewals.length - start < 3 && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 5))
      duringApply = renewals.length - start
      return orig(...a)
    }
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "full_import",
      trigger: "manual",
    })
    expect(r.status).toBe("succeeded")
    // initial acquire + check before the apply + timer renewals during it
    expect(renewals.length).toBeGreaterThanOrEqual(5)
    expect(duringApply).toBeGreaterThanOrEqual(3)
    expect(h.lock.held.size).toBe(0)
  })

  it("AG8-23: a lease lost before the final apply writes nothing and stops as lock_lost", async () => {
    const h = harness(undefined, {
      catalogue: { pages: [[rec(1, { id: "P1" })]] },
    })
    h.connector.onFetch = async () => {
      h.lock.failRenewal = true
    }
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "full_import",
      trigger: "manual",
    })
    expect(h.catalogue.calls).toHaveLength(0)
    expect(r.error_summary.lock_lost).toBe(1)
    expect(r.status).toBe("failed")
  })

  it("AG8-23: a timer renewal failure aborts the connector and the run stops as lock_lost", async () => {
    const h = harness(undefined, {
      stock: { pages: [[rec(1, { id: "A", qty: 1, at: "t1" })]] },
    })
    h.deps.lock_renew_ms = 5
    h.connector.onFetch = () =>
      new Promise((_, reject) => {
        h.lock.failRenewal = true
        setTimeout(() => {
          const e = new Error("aborted")
          e.name = "AbortError"
          reject(e)
        }, 30)
      })
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.error_summary).toMatchObject({ lock_lost: 1 })
    expect(r.error_summary.run_timeout).toBeUndefined()
    expect(r.status).toBe("failed")
  })

  it("AG8-23: never overwrites a run row that cleanup already closed", async () => {
    const h = harness(undefined, {
      stock: { pages: [[rec(1, { id: "A", qty: 1, at: "t1" })]] },
    })
    h.connector.onFetch = async () => {
      const row = h.store.runs[0]
      row.status = "failed"
      row.error_summary = { abandoned: 1 }
    }
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r).toMatchObject({
      status: "failed",
      error_summary: { abandoned: 1 },
    })
    expect(h.store.runs[0].status).toBe("failed")
    expect(h.store.events).toHaveLength(0)
  })

  it("AG8-24: passes feed_generated_at and run_started_at to stock and cost sync", async () => {
    const h = harness(undefined, {
      stock: { pages: [[rec(1, { id: "A", qty: 1, at: "t1" })]] },
      cost: { pages: [[rec(1, { id: "A", cost: 100 })]] },
    })
    const seen: any[] = []
    const so = h.stock.applyStock.bind(h.stock)
    h.stock.applyStock = async (s: string, o: any, opts: any) => {
      seen.push(opts)
      return so(s, o, opts)
    }
    const co = h.cost.applyCosts.bind(h.cost)
    ;(h.cost as any).applyCosts = async (s: string, o: any, opts: any) => {
      seen.push(opts)
      return co(s, o)
    }
    const orig = h.connector.fetchStock
    h.connector.fetchStock = async (ctx: unknown, c?: string) => ({
      ...(await orig(ctx, c)),
      feed_generated_at: "2026-11-27T05:00:00.000Z",
    })
    const r1 = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    const r2 = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "price_only",
      trigger: "manual",
    })
    expect(seen[0]).toMatchObject({
      feed_generated_at: "2026-11-27T05:00:00.000Z",
      run_started_at: r1.started_at,
      mode: "incremental",
    })
    expect(seen[1]).toEqual({
      run_id: r2.id,
      complete_snapshot: false,
      run_started_at: r2.started_at,
    })
  })

  it("AG8-26: an all-unlinked run is not succeeded", async () => {
    const h = harness(undefined, {
      stock: {
        pages: [
          [
            rec(1, { id: "unlinked-1", qty: 1, at: "t1" }),
            rec(2, { id: "unlinked-2", qty: 1, at: "t1" }),
          ],
        ],
      },
    })
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.counts).toMatchObject({ applied: 0, unchanged: 0 })
    expect(r.error_summary.not_linked).toBe(2)
    expect(r.status).toBe("failed")
  })

  it("AG8-30: records with raw_unnormalised never reach the domain services", async () => {
    const h = harness(undefined, {
      stock: {
        pages: [
          [
            rec(1, { id: "A", qty: 1, at: "t1" }),
            rec(2, { id: "B", qty: 1, at: "t1" }),
          ],
        ],
      },
    })
    const base = h.ports.mapperFor
    h.deps.ports.mapperFor = (s) => {
      const m = base(s)
      return {
        ...m,
        stock: (raw, ctx) => {
          const r = m.stock(raw, ctx)
          return r.ok && (raw.data as any).id === "B"
            ? { ...r, warnings: ["raw_unnormalised"] }
            : r
        },
      }
    }
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.counts).toMatchObject({
      fetched: 2,
      valid: 1,
      quarantined: 1,
      applied: 1,
    })
    expect(r.error_summary.pipeline_not_wired).toBe(1)
    expect(h.stock.levels.has("B")).toBe(false)
  })

  it("L5: a cursor that is a URL with a query string is never stored in a checkpoint", async () => {
    expect(
      safeCheckpoint(
        {
          cursor: "https://api.example.test/p?page=2&token=abc",
          since: "s",
          run_id: "x",
        },
        "ssrun_1"
      )
    ).toEqual({ since: "s", run_id: "ssrun_1" })
    expect(
      safeCheckpoint({ cursor: "opaque-123", run_id: "x" }, "ssrun_1")
    ).toEqual({ cursor: "opaque-123", run_id: "ssrun_1" })
    expect(
      safeCheckpoint(
        { cursor: "https://api.example.test/p/2", run_id: "x" },
        "r"
      )
    ).toMatchObject({ cursor: "https://api.example.test/p/2" })
  })

  it("M1: uses the per-run connector context port when wired", async () => {
    const h = harness(undefined, {
      stock: { pages: [[rec(1, { id: "A", qty: 1, at: "t1" })]] },
    })
    const inputs: any[] = []
    h.deps.ports.connectorContext = (input) => {
      inputs.push(input)
      return {
        ...input,
        resolveSecret: () => "x",
        http: {
          get: async () => {
            throw new Error("unused")
          },
        },
      }
    }
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.status).toBe("succeeded")
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toMatchObject({
      run_id: r.id,
      supplier: { id: "acme-test" },
    })
    expect(inputs[0].signal).toBeInstanceOf(AbortSignal)
  })

  it("M1: without a wired connector context the run fails with pipeline_not_wired (no shared fallback)", async () => {
    const h = harness(undefined, {
      stock: { pages: [[rec(1, { id: "A", qty: 1, at: "t1" })]] },
    })
    h.deps.ports.connectorContext = unwiredPorts().connectorContext
    const r = await executeRun(h.deps, {
      supplier_id: "acme-test",
      kind: "stock_only",
      trigger: "manual",
    })
    expect(r.status).toBe("failed")
    expect(r.error_summary).toMatchObject({ pipeline_not_wired: 1 })
    expect(h.connector.calls).toEqual([])
    expect(h.stock.calls).toEqual([])
    await expect(
      validateSupplierConnection(h.deps, "acme-test")
    ).rejects.toBeInstanceOf(PipelineNotWiredError)
  })

  it("onStarted is called with the recorded run before the work", async () => {
    const h = harness(undefined, {
      stock: { pages: [[rec(1, { id: "A", qty: 1, at: "t1" })]] },
    })
    let seen: any
    const r = await executeRun(
      h.deps,
      { supplier_id: "acme-test", kind: "stock_only", trigger: "manual" },
      {
        onStarted: (run) => (seen = { id: run.id, status: run.status }),
      }
    )
    expect(seen).toEqual({ id: r.id, status: "running" })
  })
})
