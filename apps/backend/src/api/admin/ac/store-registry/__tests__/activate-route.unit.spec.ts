import { POST } from "../[id]/activate/route"

const activateStore = jest.fn()
jest.mock("../../../../../workflows/store-registry", () => ({
  activateStore: (...a: unknown[]) => activateStore(...a),
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (body: unknown, user = true, id = "sc_1") =>
  ({
    params: { id },
    body,
    auth_context: user ? { actor_type: "user", actor_id: "u_1" } : undefined,
    scope: { resolve: () => ({ listUsers: async () => [{ id: "u_1" }] }) },
  }) as any

beforeEach(() => jest.resetAllMocks())

describe("POST /admin/ac/store-registry/:id/activate", () => {
  it("403 without an admin; never activates", async () => {
    const r = res()
    await POST(req({ idempotency_key: "k1" }, false), r)
    expect(r.statusCode).toBe(403)
    expect(activateStore).not.toHaveBeenCalled()
  })
  it("400 without an idempotency key", async () => {
    const r = res()
    await POST(req({}), r)
    expect(r.statusCode).toBe(400)
    expect(activateStore).not.toHaveBeenCalled()
  })
  it("403 governance_denied with reasons when denied", async () => {
    activateStore.mockResolvedValue({
      outcome: "deny",
      reasons: ["level0"],
      policy_version: 3,
    })
    const r = res()
    await POST(req({ idempotency_key: "k1" }), r)
    expect(r.statusCode).toBe(403)
    expect(r.body).toMatchObject({
      code: "governance_denied",
      reasons: ["level0"],
      policy_version: 3,
    })
  })
  it("403 approval_required carries the approval request id", async () => {
    activateStore.mockResolvedValue({
      outcome: "require_approval",
      reasons: [],
      approval_request_id: "ar_1",
      policy_version: 3,
    })
    const r = res()
    await POST(req({ idempotency_key: "k1" }), r)
    expect(r.statusCode).toBe(403)
    expect(r.body.code).toBe("approval_required")
    expect(r.body.approval_request_id).toBe("ar_1")
  })
  it("200 on allow, passing the path store id and admin actor", async () => {
    activateStore.mockResolvedValue({
      outcome: "allow",
      entry: { id: "sc_1" },
      changed: true,
    })
    const r = res()
    await POST(req({ idempotency_key: "k1", approval_id: "ap_1" }), r)
    expect(activateStore).toHaveBeenCalledWith(expect.anything(), {
      store_id: "sc_1",
      actor: { type: "admin", id: "u_1" },
      idempotency_key: "k1",
      approval_id: "ap_1",
    })
    expect(r.body).toEqual({ store: { id: "sc_1" }, changed: true })
  })
})
