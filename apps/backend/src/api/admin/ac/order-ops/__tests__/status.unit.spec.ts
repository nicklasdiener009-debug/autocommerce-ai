import { GET } from "../status/route"
import { OrderOpsError } from "../../../../../modules/order-ops/errors"

function run(query: Record<string, unknown>, opts: { channel?: boolean; svc?: any } = {}) {
  const svc = opts.svc ?? {
    statusSummary: jest.fn(async () => ({ total: 2, by_status: { received: 2 } })),
  }
  const scope = {
    resolve: (k: string) =>
      k === "order_ops"
        ? svc
        : { listSalesChannels: jest.fn(async () => (opts.channel === false ? [] : [{ id: "sc_1" }])) },
  }
  const out: { status: number; body: any } = { status: 200, body: undefined }
  const res: any = {
    status(n: number) { out.status = n; return res },
    json(b: unknown) { out.body = b; return res },
  }
  return GET({ query, scope } as any, res).then(() => ({ ...out, svc }))
}

describe("GET /admin/ac/order-ops/status", () => {
  it("returns the store's counts", async () => {
    const r = await run({ store_id: "sc_1" })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({
      store_id: "sc_1",
      total: 2,
      by_status: { received: 2 },
      statuses: [{ status: "received", count: 2 }],
    })
    expect(r.svc.statusSummary).toHaveBeenCalledWith("sc_1")
  })
  it("400 without or with an invalid store_id or extra keys", async () => {
    expect((await run({})).status).toBe(400)
    expect((await run({ store_id: "a b" })).status).toBe(400)
    expect((await run({ store_id: "sc_1", x: "1" })).status).toBe(400)
  })
  it("404 for an unknown store, without touching the module", async () => {
    const r = await run({ store_id: "sc_9" }, { channel: false })
    expect(r.status).toBe(404)
    expect(r.body.code).toBe("store_not_found")
    expect(r.svc.statusSummary).not.toHaveBeenCalled()
  })
  it("maps coded module errors", async () => {
    const svc = { statusSummary: jest.fn(async () => { throw new OrderOpsError("invalid_request", 400, "bad") }) }
    const r = await run({ store_id: "sc_1" }, { svc })
    expect(r.status).toBe(400)
    expect(r.body).toEqual({ code: "invalid_request", message: "bad" })
  })
})
