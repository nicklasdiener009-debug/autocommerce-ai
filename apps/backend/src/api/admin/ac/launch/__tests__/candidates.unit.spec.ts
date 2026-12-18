import { StoreLaunchError } from "../../../../../modules/store-launch/errors"
import { GET, portsOf } from "../candidates/route"

const stores = { getStore: jest.fn(), liveLinkIds: jest.fn() }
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

  it("is for existing signed-in admin users only: deleted user and missing auth are 403", async () => {
    users.listUsers.mockResolvedValue([])
    let r = res()
    await GET(req(), r)
    expect(r.statusCode).toBe(403)
    r = res()
    await GET(req({ auth_context: undefined }), r)
    expect(r.statusCode).toBe(403)
    expect(lib.listCandidates).not.toHaveBeenCalled()
  })

  it("limit and offset stay inside the shared bounds", async () => {
    for (const q of [
      { limit: "0" },
      { limit: "101" },
      { offset: "-1" },
      { offset: "1000001" },
    ]) {
      const r = res()
      await GET(req({ query: { store_id: "store_1", ...q } }), r)
      expect(r.statusCode).toBe(400)
    }
    lib.listCandidates.mockResolvedValue({ candidates: [], next_offset: null })
    for (const q of [{ limit: "1" }, { limit: "100" }, { offset: "1000000" }]) {
      const r = res()
      await GET(req({ query: { store_id: "store_1", ...q } }), r)
      expect(r.statusCode).toBe(200)
    }
    expect(lib.listCandidates).toHaveBeenCalledTimes(3)
  })

  it("the ports read links with a product in id order and liveness for this store only", async () => {
    lib.listCandidates.mockResolvedValue({ candidates: [], next_offset: null })
    await GET(req(), res())
    expect(lib.listCandidates).toHaveBeenCalledTimes(1)
    const ports = portsOf(req(), "store_b")
    catalogue.listSupplierProductLinks.mockResolvedValue([])
    await ports.listLinks({ skip: 5, take: 50 })
    expect(catalogue.listSupplierProductLinks).toHaveBeenCalledWith(
      { product_id: { $ne: null } },
      { skip: 5, take: 50, order: { id: "ASC" } }
    )
    stores.liveLinkIds.mockResolvedValue(new Set(["l1"]))
    expect(await ports.liveLinks(["l1", "l2"], "store_b")).toEqual(
      new Set(["l1"])
    )
    expect(stores.liveLinkIds).toHaveBeenCalledWith("store_b", ["l1", "l2"])
  })
})
