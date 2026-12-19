import { rowToRun, serviceStore } from "../store"

const row = (over: Record<string, unknown> = {}) => ({
  id: "run_1",
  supplier_id: "s1",
  domain: "catalogue",
  kind: "full",
  effective_kind: "full",
  trigger: "schedule",
  status: "ok",
  started_at: new Date("2026-12-10T10:00:00Z"),
  finished_at: null,
  counts: { fetched: 1 },
  ...over,
})

describe("rowToRun", () => {
  it("turns dates into ISO strings and fills defaults", () => {
    const r = rowToRun(row())
    expect(r.started_at).toBe("2026-12-10T10:00:00.000Z")
    expect(r.finished_at).toBeUndefined()
    expect(r.attempt).toBe(1)
    expect(r.recovers_run_id).toBeNull()
    expect(r.error_summary).toEqual({})
    expect(r.quarantine).toEqual([])
    expect(r.derived_results).toEqual({})
    expect(r.checkpoint_in).toBeUndefined()
  })
  it("keeps given values", () => {
    const r = rowToRun(
      row({
        finished_at: "2026-12-10T11:00:00Z",
        attempt: 3,
        recovers_run_id: "run_0",
        derived_results: { cost_missing: 2 },
      })
    )
    expect(r.finished_at).toBe("2026-12-10T11:00:00.000Z")
    expect(r.attempt).toBe(3)
    expect(r.recovers_run_id).toBe("run_0")
    expect(r.derived_results).toEqual({ cost_missing: 2 })
  })
})

function svc(over: Record<string, any> = {}) {
  return {
    createSupplierSyncRuns: jest.fn(async (r: any) =>
      row({ ...r, id: "run_new" })
    ),
    updateSupplierSyncRuns: jest.fn(async () => undefined),
    listSupplierSyncRuns: jest.fn(async () => [row()]),
    listSupplierSyncCheckpoints: jest.fn(async () => []),
    updateSupplierSyncCheckpoints: jest.fn(),
    createSupplierSyncCheckpoints: jest.fn(),
    createSupplierSyncEvents: jest.fn(),
    listSupplierSyncEvents: jest.fn(async () => []),
    listProductQualityScores: jest.fn(async () => []),
    createProductQualityScores: jest.fn(),
    updateProductQualityScores: jest.fn(),
    ...over,
  }
}

describe("serviceStore", () => {
  it("createRun converts ISO dates to Date and returns the report", async () => {
    const s = svc()
    const out = await serviceStore(s).createRun({
      started_at: "2026-12-10T10:00:00.000Z",
    } as any)
    expect(s.createSupplierSyncRuns.mock.calls[0][0].started_at).toBeInstanceOf(
      Date
    )
    expect(out.id).toBe("run_new")
  })
  it("updateRun never sends the id inside the patch and nulls cleared checkpoints", async () => {
    const s = svc()
    await serviceStore(s).updateRun("run_1", {
      id: "other",
      status: "failed",
      finished_at: "2026-12-10T11:00:00.000Z",
      checkpoint_out: undefined,
    } as any)
    const arg = (s.updateSupplierSyncRuns.mock.calls[0] as any[])[0]
    expect(arg.id).toBe("run_1")
    expect(arg.finished_at).toBeInstanceOf(Date)
    expect(arg.checkpoint_out).toBeNull()
    expect("checkpoint_in" in arg).toBe(false)
  })
  it("getRun returns null when absent", async () => {
    const s = svc({ listSupplierSyncRuns: jest.fn(async () => []) })
    expect(await serviceStore(s).getRun("x")).toBeNull()
  })
  it("listRuns builds filters and orders newest first", async () => {
    const s = svc()
    const since = new Date("2026-12-01T00:00:00Z")
    await serviceStore(s).listRuns(
      {
        supplier_id: "s1" as any,
        domain: "catalogue" as any,
        status: ["ok"] as any,
        since,
        exclude_kinds: ["recovery"],
      },
      5
    )
    const [filters, opts] = s.listSupplierSyncRuns.mock.calls[0] as any[]
    expect(filters).toEqual({
      supplier_id: "s1",
      domain: "catalogue",
      status: ["ok"],
      started_at: { $gte: since },
      kind: { $nin: ["recovery"] },
    })
    expect(opts).toEqual({ take: 5, order: { started_at: "DESC" } })
  })
  it("getCheckpoint maps only the present fields", async () => {
    const s = svc({
      listSupplierSyncCheckpoints: jest.fn(async () => [
        { run_id: "r", cursor: "c", since: null, sequence: 0 },
      ]),
    })
    expect(
      await serviceStore(s).getCheckpoint("s1" as any, "catalogue" as any)
    ).toEqual({
      run_id: "r",
      cursor: "c",
      sequence: 0,
    })
    const none = svc()
    expect(
      await serviceStore(none).getCheckpoint("s1" as any, "catalogue" as any)
    ).toBeNull()
  })
  it("saveCheckpoint creates when absent and updates when present", async () => {
    const a = svc()
    await serviceStore(a).saveCheckpoint(
      "s1" as any,
      "catalogue" as any,
      { run_id: "r", cursor: "c" } as any
    )
    expect(a.createSupplierSyncCheckpoints).toHaveBeenCalledWith({
      supplier_id: "s1",
      domain: "catalogue",
      cursor: "c",
      since: null,
      sequence: null,
      run_id: "r",
    })
    const b = svc({
      listSupplierSyncCheckpoints: jest.fn(async () => [{ id: "cp1" }]),
    })
    await serviceStore(b).saveCheckpoint(
      "s1" as any,
      "catalogue" as any,
      { run_id: "r2" } as any
    )
    expect(b.updateSupplierSyncCheckpoints).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cp1", run_id: "r2" })
    )
    expect(b.createSupplierSyncCheckpoints).not.toHaveBeenCalled()
  })
  it("addEvents skips an empty list and converts dates and code", async () => {
    const s = svc()
    const st = serviceStore(s)
    await st.addEvents([])
    expect(s.createSupplierSyncEvents).not.toHaveBeenCalled()
    await st.addEvents([
      {
        supplier_id: "s1",
        run_id: "r",
        domain: "catalogue",
        type: "run_failed",
        occurred_at: "2026-12-10T10:00:00.000Z",
      } as any,
    ])
    const [e] = s.createSupplierSyncEvents.mock.calls[0][0]
    expect(e.code).toBeNull()
    expect(e.occurred_at).toBeInstanceOf(Date)
  })
  it("listEvents maps rows back to ISO", async () => {
    const s = svc({
      listSupplierSyncEvents: jest.fn(async () => [
        {
          supplier_id: "s1",
          run_id: "r",
          domain: "catalogue",
          type: "t",
          code: "c",
          occurred_at: new Date("2026-12-10T10:00:00Z"),
          extra: 1,
        },
      ]),
    })
    const [e] = await serviceStore(s).listEvents("s1" as any, new Date(0))
    expect(e).toEqual({
      supplier_id: "s1",
      run_id: "r",
      domain: "catalogue",
      type: "t",
      code: "c",
      occurred_at: "2026-12-10T10:00:00.000Z",
    })
  })
  it("upsertQualityScores creates new links and updates known ones", async () => {
    const s = svc({
      listProductQualityScores: jest.fn(async () => [
        { id: "q1", link_id: "l1" },
      ]),
    })
    const st = serviceStore(s)
    await st.upsertQualityScores([])
    expect(s.listProductQualityScores).not.toHaveBeenCalled()
    const base = {
      supplier_id: "s1",
      product_id: null,
      score: 80,
      rules_version: "v1",
      components: {},
      computed_at: "2026-12-10T10:00:00.000Z",
    }
    await st.upsertQualityScores([
      { link_id: "l1", ...base } as any,
      { link_id: "l2", ...base } as any,
    ])
    expect(
      s.createProductQualityScores.mock.calls[0][0].map((r: any) => r.link_id)
    ).toEqual(["l2"])
    const upd = s.updateProductQualityScores.mock.calls[0][0]
    expect(upd).toHaveLength(1)
    expect(upd[0]).toMatchObject({ id: "q1", link_id: "l1" })
    expect(upd[0].computed_at).toBeInstanceOf(Date)
  })
  it("upsertQualityScores with only new rows never calls update", async () => {
    const s = svc()
    await serviceStore(s).upsertQualityScores([
      {
        link_id: "l9",
        supplier_id: "s1",
        product_id: null,
        score: 1,
        rules_version: "v",
        components: {},
        computed_at: "2026-12-10T10:00:00.000Z",
      } as any,
    ])
    expect(s.updateProductQualityScores).not.toHaveBeenCalled()
  })
  it("listQualityScores filters, pages and maps nulls", async () => {
    const s = svc({
      listProductQualityScores: jest.fn(async () => [
        {
          link_id: "l1",
          supplier_id: "s1",
          rules_version: "v",
          components: {},
          computed_at: new Date("2026-12-10T10:00:00Z"),
        },
      ]),
    })
    const out = await serviceStore(s).listQualityScores({
      supplier_id: "s1" as any,
      link_ids: ["l1"],
      max_score: 0,
      take: 10,
    })
    const [filters, opts] = s.listProductQualityScores.mock.calls[0] as any[]
    expect(filters).toEqual({
      supplier_id: "s1",
      link_id: ["l1"],
      score: { $lte: 0 },
    })
    expect(opts).toEqual({ take: 10, skip: 0, order: { score: "ASC" } })
    expect(out[0]).toMatchObject({ product_id: null, score: null })
  })
})
