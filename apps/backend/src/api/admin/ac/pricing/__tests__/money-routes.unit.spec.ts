import { POST as apply } from "../proposals/[id]/apply/route"
import { POST as reject } from "../proposals/[id]/reject/route"
import { POST as rollback } from "../history/[id]/rollback/route"

const applyProposal = jest.fn()
const proposeRollback = jest.fn()
const rejectProposal = jest.fn()
jest.mock("../../../../../workflows/pricing/apply", () => ({
  applyProposal: (...a: unknown[]) => applyProposal(...a),
}))
jest.mock("../../../../../workflows/pricing/propose", () => ({
  proposeRollback: (...a: unknown[]) => proposeRollback(...a),
}))
jest.mock("../../../../../workflows/pricing/store-prices", () => ({
  pricingService: () => ({ rejectProposal }),
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (c: number) => ((r.statusCode = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (
  body: unknown,
  opts: { user?: boolean | "api-key" | "deleted"; id?: string } = {}
) =>
  ({
    params: { id: opts.id ?? "prop_1" },
    body,
    auth_context:
      opts.user === false
        ? undefined
        : opts.user === "api-key"
          ? { actor_type: "api-key", actor_id: "key_1" }
          : { actor_type: "user", actor_id: "u_1" },
    scope: {
      resolve: () => ({
        listUsers: async () => (opts.user === "deleted" ? [] : [{ id: "u_1" }]),
      }),
    },
  }) as any

beforeEach(() => jest.resetAllMocks())

describe.each([
  ["apply", apply, { store_id: "sc_1" }],
  ["reject", reject, { store_id: "sc_1" }],
  ["rollback", rollback, { store_id: "sc_1" }],
] as const)("%s price route guards", (_n, handler, ok) => {
  const untouched = () => {
    expect(applyProposal).not.toHaveBeenCalled()
    expect(rejectProposal).not.toHaveBeenCalled()
    expect(proposeRollback).not.toHaveBeenCalled()
  }
  it.each([false, "api-key", "deleted"] as const)(
    "403 for caller %s; no price change",
    async (user) => {
      const r = res()
      await handler(req(ok, { user }), r)
      expect(r.statusCode).toBe(403)
      expect(r.body.code).toBe("forbidden")
      untouched()
    }
  )
  it("404 for a malformed id", async () => {
    const r = res()
    await handler(req(ok, { id: "a/b" }), r)
    expect(r.statusCode).toBe(404)
    untouched()
  })
  it("400 without a store_id (store scope is mandatory)", async () => {
    const r = res()
    await handler(req({}), r)
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe("invalid_request")
    untouched()
  })
  it("400 for unknown keys (no price smuggled in the body)", async () => {
    const r = res()
    await handler(req({ ...ok, price: 1 }), r)
    expect(r.statusCode).toBe(400)
    untouched()
  })
})

describe("apply", () => {
  it("passes store, proposal, approval and the admin actor through", async () => {
    applyProposal.mockResolvedValue({ proposal: { id: "prop_1" } })
    const r = res()
    await apply(req({ store_id: "sc_1", approval_id: "ap_1" }), r)
    expect(applyProposal).toHaveBeenCalledWith(expect.anything(), {
      store_id: "sc_1",
      proposal_id: "prop_1",
      approval_id: "ap_1",
      actor: { type: "admin", id: "u_1" },
    })
    expect(r.body).toEqual({ proposal: { id: "prop_1" } })
  })
  it("does not swallow a non-coded failure", async () => {
    applyProposal.mockRejectedValue(new Error("boom"))
    await expect(apply(req({ store_id: "sc_1" }), res())).rejects.toThrow(
      "boom"
    )
  })
})

describe("reject", () => {
  it("rejects within the given store, recorded against the admin id", async () => {
    rejectProposal.mockResolvedValue({ id: "prop_1", status: "rejected" })
    const r = res()
    await reject(req({ store_id: "sc_1" }), r)
    expect(rejectProposal).toHaveBeenCalledWith("sc_1", "prop_1", "u_1")
    expect(r.body).toEqual({ proposal: { id: "prop_1", status: "rejected" } })
  })
})

describe("rollback", () => {
  it("201 for a new rollback proposal, 200 for a repeat", async () => {
    proposeRollback.mockResolvedValueOnce({ created: true })
    const a = res()
    await rollback(req({ store_id: "sc_1" }), a)
    expect(a.statusCode).toBe(201)
    proposeRollback.mockResolvedValueOnce({ created: false })
    const b = res()
    await rollback(req({ store_id: "sc_1" }), b)
    expect(b.statusCode).toBe(200)
    expect(proposeRollback).toHaveBeenCalledWith(
      expect.anything(),
      { store_id: "sc_1", history_id: "prop_1" },
      { type: "admin", id: "u_1" }
    )
  })
})
