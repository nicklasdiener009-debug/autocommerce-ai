import { FinanceError } from "../../../../../lib/finance/errors"
import { FINANCE_LEDGER_MODULE } from "../../../../../modules/finance-ledger"

const run = jest.fn()
jest.mock("../../../../../workflows/finance/reconcile", () => ({
  reconcileFinanceWorkflow: () => ({ run: (...a: unknown[]) => run(...a) }),
}))

import { GET as entriesGet, POST as entriesPost } from "../entries/route"
import { GET as csvGet } from "../entries.csv/route"
import { POST as reconPost } from "../reconciliations/route"
import { GET as reconGet } from "../reconciliations/[id]/route"

const res = () => {
  const r: any = {
    statusCode: 200,
    body: undefined,
    headers: {} as Record<string, string>,
  }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  r.send = (b: unknown) => ((r.body = b), r)
  r.setHeader = (k: string, v: string) => ((r.headers[k] = v), r)
  return r
}
const svc = {
  listEntries: jest.fn(),
  orderTotals: jest.fn(),
  record: jest.fn(),
  correct: jest.fn(),
  exportEntries: jest.fn(),
  getRun: jest.fn(),
}
const listUsers = jest.fn()
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "run_1" },
    query: { store_id: "store_1" },
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: {
      resolve: (k: string) =>
        k === FINANCE_LEDGER_MODULE
          ? svc
          : k === "user"
            ? { listUsers }
            : undefined,
    },
    ...over,
  }) as any

beforeEach(() => {
  jest.resetAllMocks()
  listUsers.mockResolvedValue([{ id: "user_1" }])
})

const adjustment = {
  kind: "adjustment",
  store_id: "store_1",
  order_id: "o1",
  amount_minor: -500,
  currency: "eur",
  status: "confirmed",
  source_ref: "ticket:1",
  idempotency_key: "idem-1",
  occurred_at: "2026-03-10T10:00:00Z",
}
const correction = {
  kind: "correction",
  store_id: "store_1",
  corrects_entry_id: "e1",
  amount_minor: 100,
  currency: "eur",
  source_ref: "ticket:2",
  idempotency_key: "idem-2",
  occurred_at: "2026-03-10T10:00:00Z",
}
const recon = {
  store_id: "store_1",
  from: "2026-03-01T00:00:00Z",
  to: "2026-03-02T00:00:00Z",
}

describe("ledger writes and reconciliation need a signed-in admin user (fail closed)", () => {
  it.each([
    ["entry", entriesPost, adjustment],
    ["reconciliation", reconPost, recon],
  ] as const)(
    "%s: API keys, malformed actors and deleted users get 403",
    async (_n, h, body) => {
      for (const auth_context of [
        undefined,
        { actor_type: "api-key", actor_id: "k" },
        { actor_type: "user" },
        { actor_type: "user", actor_id: "bad id" },
      ]) {
        const r = res()
        await (h as any)(req({ auth_context, body }), r)
        expect([r.statusCode, r.body.code]).toEqual([403, "forbidden"])
      }
      listUsers.mockResolvedValue([])
      const gone = res()
      await (h as any)(req({ body }), gone)
      expect(gone.statusCode).toBe(403)
      expect(svc.record).not.toHaveBeenCalled()
      expect(svc.correct).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
    }
  )
})

describe("POST /admin/ac/finance/entries", () => {
  it("rejects anything but a strict adjustment or correction", async () => {
    for (const body of [
      {},
      { ...adjustment, kind: "sale" },
      { ...adjustment, amount_minor: 1.5 },
      { ...adjustment, amount_minor: 2 ** 60 },
      { ...adjustment, currency: "EUR" },
      { ...adjustment, status: "paid" },
      { ...adjustment, source: "system" },
      { ...adjustment, occurred_at: "yesterday" },
      { ...correction, order_id: "o1" },
      { ...correction, corrects_entry_id: undefined },
    ]) {
      const r = res()
      await entriesPost(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.record).not.toHaveBeenCalled()
    expect(svc.correct).not.toHaveBeenCalled()
  })

  it("records an adjustment as admin source in its own key namespace; 201 new, 200 repeat", async () => {
    svc.record.mockResolvedValueOnce({ created: true, entry: { id: "e" } })
    const a = res()
    await entriesPost(req({ body: adjustment }), a)
    expect(a.statusCode).toBe(201)
    expect(svc.record.mock.calls[0][0]).toMatchObject({
      idempotency_key: "admin:store_1:idem-1",
      source: "admin",
      recorded_by: "user_1",
      amount_minor: -500,
    })
    svc.record.mockResolvedValueOnce({ created: false, entry: { id: "e" } })
    const b = res()
    await entriesPost(req({ body: adjustment }), b)
    expect(b.statusCode).toBe(200)
  })

  it("corrections go through correct(), never record()", async () => {
    svc.correct.mockResolvedValue({ created: true })
    const r = res()
    await entriesPost(req({ body: correction }), r)
    expect(r.statusCode).toBe(201)
    expect(svc.correct.mock.calls[0][0]).toMatchObject({
      corrects_entry_id: "e1",
      idempotency_key: "admin:store_1:idem-2",
      source: "admin",
    })
    expect(svc.record).not.toHaveBeenCalled()
  })

  it("a reused key for something else is a coded 409; unknown errors propagate", async () => {
    svc.record.mockRejectedValueOnce(
      new FinanceError("idempotency_conflict", 409, "other")
    )
    const r = res()
    await entriesPost(req({ body: adjustment }), r)
    expect([r.statusCode, r.body.code]).toEqual([409, "idempotency_conflict"])
    svc.record.mockRejectedValueOnce(new Error("db"))
    await expect(entriesPost(req({ body: adjustment }), res())).rejects.toThrow(
      "db"
    )
  })
})

describe("GET /admin/ac/finance/entries", () => {
  it("is store-scoped and strict", async () => {
    for (const query of [
      {},
      { store_id: "bad id" },
      { store_id: "s", kind: "nope" },
      { store_id: "s", from: "yesterday" },
      { store_id: "s", limit: "201" },
      { store_id: "s", extra: "1" },
    ]) {
      const r = res()
      await entriesGet(req({ query }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.listEntries).not.toHaveBeenCalled()
  })

  it("adds order totals only when an order is named", async () => {
    svc.listEntries.mockResolvedValue({ entries: [], count: 0 })
    const a = res()
    await entriesGet(req(), a)
    expect(a.body).toEqual({ entries: [], count: 0, limit: 50, offset: 0 })
    expect(svc.orderTotals).not.toHaveBeenCalled()
    svc.orderTotals.mockResolvedValue({ confirmed: 1 })
    const b = res()
    await entriesGet(req({ query: { store_id: "store_1", order_id: "o1" } }), b)
    expect(svc.orderTotals).toHaveBeenCalledWith("store_1", "o1")
    expect(b.body.totals).toEqual({ confirmed: 1 })
  })

  it("maps coded errors", async () => {
    svc.listEntries.mockRejectedValueOnce(
      new FinanceError("bad_range", 400, "x")
    )
    const r = res()
    await entriesGet(req(), r)
    expect(r.statusCode).toBe(400)
  })
})

describe("CSV export", () => {
  it("returns a no-store download and validates the period", async () => {
    const bad = res()
    await csvGet(req({ query: { store_id: "s", from: "x" } }), bad)
    expect(bad.statusCode).toBe(400)
    svc.exportEntries.mockResolvedValue([])
    const r = res()
    await csvGet(req(), r)
    expect(r.statusCode).toBe(200)
    expect(r.headers["Content-Type"]).toMatch(/^text\/csv/)
    expect(r.headers["Cache-Control"]).toBe("no-store")
    expect(r.headers["Content-Disposition"]).toContain("attachment")
    expect(typeof r.body).toBe("string")
  })

  it("an oversized period is a coded 400, not a truncated file", async () => {
    svc.exportEntries.mockRejectedValueOnce(
      new FinanceError("export_too_large", 400, "too many")
    )
    const r = res()
    await csvGet(req(), r)
    expect([r.statusCode, r.body.code]).toEqual([400, "export_too_large"])
    expect(r.headers["Content-Type"]).toBeUndefined()
  })
})

describe("reconciliation runs", () => {
  it("validates the body: from before to, bounded order list", async () => {
    for (const body of [
      {},
      { ...recon, from: recon.to, to: recon.from },
      { ...recon, from: recon.to },
      { ...recon, order_ids: Array.from({ length: 101 }, (_, i) => `o${i}`) },
      { ...recon, extra: 1 },
    ]) {
      const r = res()
      await reconPost(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(run).not.toHaveBeenCalled()
  })

  it("runs as the admin without throwing, answers 201 and maps workflow errors", async () => {
    run.mockResolvedValueOnce({ result: { run: { id: "r1" } }, errors: [] })
    const r = res()
    await reconPost(req({ body: recon }), r)
    expect(r.statusCode).toBe(201)
    const input = run.mock.calls[0][0]
    expect(input.throwOnError).toBe(false)
    expect(input.input).toMatchObject({
      store_id: "store_1",
      requested_by: "user_1",
    })
    run.mockResolvedValueOnce({
      result: undefined,
      errors: [{ error: new FinanceError("store_not_found", 404, "no") }],
    })
    const e = res()
    await reconPost(req({ body: recon }), e)
    expect([e.statusCode, e.body.code]).toEqual([404, "store_not_found"])
    run.mockResolvedValueOnce({ errors: [{ error: new Error("boom") }] })
    await expect(reconPost(req({ body: recon }), res())).rejects.toThrow("boom")
  })

  it("a run is read within its store; a bad id is 404", async () => {
    const nf = res()
    await reconGet(req({ params: { id: "a/b" } }), nf)
    expect(nf.statusCode).toBe(404)
    const bad = res()
    await reconGet(req({ query: {} }), bad)
    expect(bad.statusCode).toBe(400)
    svc.getRun.mockResolvedValue({ id: "run_1" })
    const ok = res()
    await reconGet(req(), ok)
    expect(svc.getRun).toHaveBeenCalledWith("run_1", "store_1")
    expect(ok.body).toEqual({ run: { id: "run_1" } })
    svc.getRun.mockRejectedValueOnce(
      new FinanceError("not_found", 404, "other store")
    )
    const other = res()
    await reconGet(req(), other)
    expect(other.statusCode).toBe(404)
  })
})

import { GET as zipGet } from "../accountant-export.zip/route"

describe("GET accountant-export.zip", () => {
  const ent = {
    id: "e1",
    store_id: "sc_a",
    order_id: "o1",
    supplier_order_id: null,
    refund_request_id: null,
    kind: "customer_capture_ref",
    amount_minor: 100,
    currency: "eur",
    status: "confirmed",
    source: "medusa",
    source_ref: "r",
    idempotency_key: "k",
    corrects_entry_id: null,
    occurred_at: new Date("2026-11-02T00:00:00Z"),
    recorded_at: new Date("2026-11-02T00:00:00Z"),
    recorded_by: "system",
  }
  const scope = (entries: unknown[]) => ({
    resolve: (k: string) =>
      k === FINANCE_LEDGER_MODULE
        ? { exportEntries: async () => entries }
        : k === "invoicing"
          ? { listForPeriod: async () => [] }
          : undefined,
  })
  it("returns a no-store zip for a valid month", async () => {
    const r = res()
    await zipGet(
      {
        query: { store_id: "sc_a", month: "2026-11" },
        scope: scope([ent]),
      } as any,
      r
    )
    expect(r.statusCode).toBe(200)
    expect(r.headers["Content-Type"]).toBe("application/zip")
    expect(r.headers["Cache-Control"]).toBe("no-store")
    expect(Buffer.isBuffer(r.body)).toBe(true)
  })
  it("rejects a bad month and unknown params with 400", async () => {
    for (const q of [
      { store_id: "sc_a", month: "2026-13" },
      { store_id: "sc_a" },
      { store_id: "sc_a", month: "2026-11", x: "1" },
    ]) {
      const r = res()
      await zipGet({ query: q, scope: scope([]) } as any, r)
      expect(r.statusCode).toBe(400)
    }
  })
})
