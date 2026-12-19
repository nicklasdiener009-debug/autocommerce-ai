import { POST } from "../reconcile/route"

const ensure = jest.fn()
jest.mock("../../../../../lib/invoicing/issue", () => ({
  ensureCreditNotesForOrder: (...a: unknown[]) => ensure(...a),
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (body: unknown, o: { user?: boolean; store?: boolean } = {}) =>
  ({
    body,
    auth_context:
      o.user === false ? undefined : { actor_type: "user", actor_id: "u_1" },
    scope: {
      resolve: (k: string) =>
        k === "user"
          ? { listUsers: async () => [{ id: "u_1" }] }
          : {
              listSalesChannels: async () =>
                o.store === false ? [] : [{ id: "sc_1" }],
            },
    },
  }) as any

beforeEach(() => jest.resetAllMocks())

describe("POST /admin/ac/invoices/reconcile", () => {
  it("403 before validating the body (caller learns nothing)", async () => {
    const r = res()
    await POST(req({ junk: true }, { user: false }), r)
    expect(r.statusCode).toBe(403)
    expect(ensure).not.toHaveBeenCalled()
  })
  it.each([
    [{ store_id: "sc_1" }],
    [{ order_id: "o_1" }],
    [{ store_id: "sc_1", order_id: "o_1", x: 1 }],
    [{ store_id: "bad id", order_id: "o_1" }],
  ])("400 for %j", async (body) => {
    const r = res()
    await POST(req(body), r)
    expect(r.statusCode).toBe(400)
    expect(ensure).not.toHaveBeenCalled()
  })
  it("404 for an unknown store; no credit notes issued", async () => {
    const r = res()
    await POST(req({ store_id: "sc_1", order_id: "o_1" }, { store: false }), r)
    expect(r.statusCode).toBe(404)
    expect(ensure).not.toHaveBeenCalled()
  })
  it("issues the missing credit notes for that store and order", async () => {
    ensure.mockResolvedValue({ issued: 1 })
    const r = res()
    await POST(req({ store_id: "sc_1", order_id: "o_1" }), r)
    expect(ensure).toHaveBeenCalledWith(expect.anything(), "sc_1", "o_1")
    expect(r.body).toEqual({ issued: 1 })
  })
})
