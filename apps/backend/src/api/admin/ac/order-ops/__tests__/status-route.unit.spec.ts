import { OrderOpsError } from "../../../../../modules/order-ops/errors"
import { GET } from "../status/route"

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (query: unknown, channels: unknown[], summary: () => unknown) =>
  ({
    query,
    scope: {
      resolve: (k: string) =>
        k === "order_ops"
          ? { statusSummary: async () => summary() }
          : { listSalesChannels: async () => channels },
    },
  }) as never

describe("GET /admin/ac/order-ops/status", () => {
  it("returns the module's per-status summary for an existing store", async () => {
    const summary = { store_id: "sc_a", total: 2, by_status: { received: 2 } }
    const r = res()
    await GET(
      req({ store_id: "sc_a" }, [{ id: "sc_a" }], () => summary),
      r
    )
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({
      ...summary,
      statuses: [{ status: "received", count: 2 }],
    })
  })
  it("answers 400 without store_id or with extra params, 404 for an unknown store", async () => {
    for (const q of [
      {},
      { store_id: "bad id" },
      { store_id: "sc_a", x: "1" },
    ]) {
      const r = res()
      await GET(
        req(q, [{ id: "sc_a" }], () => ({})),
        r
      )
      expect([q, r.statusCode, r.body.code]).toEqual([
        q,
        400,
        "invalid_request",
      ])
    }
    const r = res()
    await GET(
      req({ store_id: "sc_x" }, [], () => ({})),
      r
    )
    expect([r.statusCode, r.body.code]).toEqual([404, "store_not_found"])
  })
  it("maps coded module errors and rethrows others", async () => {
    const r = res()
    await GET(
      req({ store_id: "sc_a" }, [{ id: "sc_a" }], () => {
        throw new OrderOpsError("invalid_request", 400, "nope")
      }),
      r
    )
    expect([r.statusCode, r.body.code]).toEqual([400, "invalid_request"])
    await expect(
      GET(
        req({ store_id: "sc_a" }, [{ id: "sc_a" }], () => {
          throw new Error("boom")
        }),
        res()
      )
    ).rejects.toThrow("boom")
  })
})
