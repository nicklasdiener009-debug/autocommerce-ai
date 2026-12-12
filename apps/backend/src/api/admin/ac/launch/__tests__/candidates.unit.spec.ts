import { StoreLaunchError } from "../../../../../modules/store-launch/errors"
import { GET } from "../candidates/route"

const stores = { getStore: jest.fn(), listPublicationEvents: jest.fn() }
const lib = { listCandidates: jest.fn() }
const catalogue = { listSupplierProductLinks: jest.fn() }
const lifecycle = { currentStates: jest.fn() }
const users = { listUsers: jest.fn() }
jest.mock("../../../../../lib/launch/publish/medusa", () => ({
  containerLaunchDeps: () => ({ stores }),
}))
jest.mock("../../../../../lib/launch/candidates", () => ({
  listCandidates: (...a: unknown[]) => lib.listCandidates(...a),
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const modules: Record<string, unknown> = {
  user: users,
  supplier_catalogue: catalogue,
  lifecycle,
}
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: {},
    query: { store_id: "store_1" },
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: { resolve: (k: string) => modules[k] },
    ...over,
  }) as any

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  stores.getStore.mockResolvedValue({ id: "store_1" })
})

describe("GET /admin/ac/launch/candidates", () => {
  it("returns the page of candidates for the store", async () => {
    lib.listCandidates.mockResolvedValue({
      candidates: [{ link_id: "l1" }],
      next_offset: 50,
    })
    const r = res()
    await GET(req({ query: { store_id: "store_1", limit: "10" } }), r)
    expect(lib.listCandidates).toHaveBeenCalledWith(
      expect.anything(),
      "store_1",
      { limit: 10, offset: 0 }
    )
    expect(r.body).toEqual({
      candidates: [{ link_id: "l1" }],
      next_offset: 50,
      limit: 10,
      offset: 0,
    })
  })

  it("is for signed-in admin users only", async () => {
    const r = res()
    await GET(
      req({ auth_context: { actor_type: "api-key", actor_id: "apk_1" } }),
      r
    )
    expect(r.statusCode).toBe(403)
    expect(lib.listCandidates).not.toHaveBeenCalled()
  })

  it("needs a store: 400 without it, 404 for an unknown one, 400 for extra params", async () => {
    let r = res()
    await GET(req({ query: {} }), r)
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe("store_required")
    stores.getStore.mockRejectedValue(
      new StoreLaunchError("store_not_found", 404, "store not found")
    )
    r = res()
    await GET(req(), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await GET(req({ query: { store_id: "store_1", x: "1" } }), r)
    expect(r.statusCode).toBe(400)
    expect(lib.listCandidates).not.toHaveBeenCalled()
  })

  it("reads links with a product in id order and live state from applied events", async () => {
    lib.listCandidates.mockImplementation(async (ports: any) => {
      catalogue.listSupplierProductLinks.mockResolvedValue([
        { id: "l1", product_id: "p1" },
      ])
      await ports.listLinks({ skip: 5, take: 50 })
      expect(catalogue.listSupplierProductLinks).toHaveBeenCalledWith(
        { product_id: { $ne: null } },
        { skip: 5, take: 50, order: { id: "ASC" } }
      )
      stores.listPublicationEvents.mockResolvedValue({
        events: [{ after: { store: { linked: true } } }],
      })
      expect(await ports.isLive("l1")).toBe(true)
      expect(stores.listPublicationEvents).toHaveBeenCalledWith(
        { link_id: "l1", store_id: "store_1", status: "applied" },
        { limit: 1 }
      )
      stores.listPublicationEvents.mockResolvedValue({
        events: [{ after: { store: { linked: false } } }],
      })
      expect(await ports.isLive("l1")).toBe(false)
      return { candidates: [], next_offset: null }
    })
    const r = res()
    await GET(req(), r)
    expect(r.statusCode).toBe(200)
  })
})
