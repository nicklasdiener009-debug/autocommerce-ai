import { LifecycleError } from "../../../../../modules/lifecycle/errors"
import { LIFECYCLE_MODULE } from "../../../../../modules/lifecycle"
import { GET as list } from "../route"
import { POST as decision } from "../[id]/decision/route"

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const svc = {
  listApprovals: jest.fn(),
  decideApproval: jest.fn(),
  getApproval: jest.fn(),
}
// The route checks the signed-in user still exists (AG-015-08).
const users = {
  name: "users",
  listUsers: async ({ id }: { id: string }) => [{ id }],
}
const channels = { listSalesChannels: jest.fn() }
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "apr_1" },
    query: {},
    body: { decision: "approved", note: "evidence_reviewed" },
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: {
      resolve: (k: string) =>
        k === LIFECYCLE_MODULE
          ? svc
          : k === "user"
            ? users
            : k === "sales_channel"
              ? channels
              : undefined,
    },
    ...over,
  }) as any

beforeEach(() => jest.resetAllMocks())

describe("GET /admin/ac/approvals", () => {
  it("passes filters and defaults the paging", async () => {
    svc.listApprovals.mockResolvedValue({ approvals: [{ id: "a" }], count: 1 })
    const r = res()
    await list(
      req({ query: { subject_type: "launch", decision: "pending" } }),
      r
    )
    expect(svc.listApprovals).toHaveBeenCalledWith(
      { subject_type: "launch", decision: "pending" },
      { limit: 50, offset: 0 }
    )
    expect(r.body).toEqual({
      approvals: [{ id: "a" }],
      count: 1,
      limit: 50,
      offset: 0,
    })
  })

  it("passes a known store_id to the filter", async () => {
    channels.listSalesChannels.mockResolvedValue([{ id: "sc_a" }])
    svc.listApprovals.mockResolvedValue({ approvals: [], count: 0 })
    const r = res()
    await list(req({ query: { store_id: "sc_a" } }), r)
    expect(svc.listApprovals).toHaveBeenCalledWith(
      { store_id: "sc_a" },
      { limit: 50, offset: 0 }
    )
  })

  it("answers 400 store_not_found for an unknown store", async () => {
    channels.listSalesChannels.mockResolvedValue([])
    const r = res()
    await list(req({ query: { store_id: "sc_x" } }), r)
    expect([r.statusCode, r.body.code]).toEqual([400, "store_not_found"])
    expect(svc.listApprovals).not.toHaveBeenCalled()
  })

  it("rejects unknown filters, bad enums and over-large pages", async () => {
    for (const query of [
      { subject_type: "other" },
      { decision: "maybe" },
      { limit: "101" },
      { offset: "x" },
      { stray: "1" },
      { subject_id: "a b" },
    ]) {
      const r = res()
      await list(req({ query }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.listApprovals).not.toHaveBeenCalled()
  })

  it("maps coded errors, rethrows others", async () => {
    svc.listApprovals.mockRejectedValueOnce(
      new LifecycleError("nope", 409, "x")
    )
    const r = res()
    await list(req(), r)
    expect(r.statusCode).toBe(409)
    svc.listApprovals.mockRejectedValueOnce(new Error("boom"))
    await expect(list(req(), res())).rejects.toThrow("boom")
  })
})

describe("POST /admin/ac/approvals/:id/decision", () => {
  it("only a signed-in admin user may decide: API keys and malformed actors get 403", async () => {
    for (const auth_context of [
      undefined,
      { actor_type: "api-key", actor_id: "apk" },
      { actor_type: "user" },
      { actor_type: "user", actor_id: "bad id" },
      { actor_type: "user", actor_id: 42 },
    ]) {
      const r = res()
      await decision(req({ auth_context }), r)
      expect([r.statusCode, r.body.code]).toEqual([403, "approval_forbidden"])
    }
    expect(svc.decideApproval).not.toHaveBeenCalled()
  })

  it("validates the id and body; notes must be one of the fixed codes", async () => {
    const nf = res()
    await decision(req({ params: { id: "a/b" } }), nf)
    expect(nf.statusCode).toBe(404)
    for (const body of [
      {},
      { decision: "maybe" },
      { decision: "approved", note: "free text with PII" },
      { decision: "approved", extra: true },
    ]) {
      const r = res()
      await decision(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.decideApproval).not.toHaveBeenCalled()
  })

  it("records the decision with the auth context and the user module", async () => {
    svc.decideApproval.mockResolvedValue({ id: "apr_1", decision: "approved" })
    const r = res()
    await decision(req(), r)
    expect(svc.decideApproval).toHaveBeenCalledWith(
      "apr_1",
      { decision: "approved", note: "evidence_reviewed" },
      { actor_type: "user", actor_id: "user_1" },
      users
    )
    expect(r.body).toEqual({ approval: { id: "apr_1", decision: "approved" } })
    // A null note is allowed.
    await decision(req({ body: { decision: "rejected", note: null } }), res())
    expect(svc.decideApproval).toHaveBeenCalledTimes(2)
  })

  it("with store_id: another store's or a global approval is 404 and never decided (B122-04)", async () => {
    for (const stored of [{ store_id: "sc_b" }, { store_id: null }, null]) {
      svc.getApproval.mockResolvedValueOnce(
        stored && { id: "apr_1", ...stored }
      )
      const r = res()
      await decision(
        req({ body: { decision: "approved", store_id: "sc_a" } }),
        r
      )
      expect(r.statusCode).toBe(404)
    }
    expect(svc.decideApproval).not.toHaveBeenCalled()
    // Its own store: decided, store_id not passed on as decision input.
    svc.getApproval.mockResolvedValueOnce({ id: "apr_1", store_id: "sc_a" })
    svc.decideApproval.mockResolvedValue({ id: "apr_1", decision: "approved" })
    const r = res()
    await decision(req({ body: { decision: "approved", store_id: "sc_a" } }), r)
    expect(r.statusCode).toBe(200)
    expect(svc.decideApproval).toHaveBeenCalledWith(
      "apr_1",
      { decision: "approved" },
      { actor_type: "user", actor_id: "user_1" },
      users
    )
    // A malformed store_id is 400; an API key is 403 before the store is read.
    const bad = res()
    await decision(
      req({ body: { decision: "approved", store_id: "a b" } }),
      bad
    )
    expect(bad.statusCode).toBe(400)
    const key = res()
    await decision(
      req({
        body: { decision: "approved", store_id: "sc_a" },
        auth_context: { actor_type: "api-key", actor_id: "apk_1" },
      }),
      key
    )
    expect(key.statusCode).toBe(403)
    expect(svc.getApproval).toHaveBeenCalledTimes(4)
  })

  it("maps coded errors (e.g. self-approval or expired) and rethrows unknown ones", async () => {
    svc.decideApproval.mockRejectedValueOnce(
      new LifecycleError("approval_expired", 409, "expired")
    )
    const r = res()
    await decision(req(), r)
    expect([r.statusCode, r.body.code]).toEqual([409, "approval_expired"])
    svc.decideApproval.mockRejectedValueOnce(new Error("x"))
    await expect(decision(req(), res())).rejects.toThrow("x")
  })
})
