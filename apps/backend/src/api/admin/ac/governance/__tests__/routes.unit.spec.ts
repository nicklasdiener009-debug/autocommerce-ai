import { GovernanceError } from "../../../../../lib/governance/errors"
import { GOVERNANCE_MODULE } from "../../../../../modules/governance"
import { GET as approvalsList } from "../approvals/route"
import { GET as approvalGet } from "../approvals/[id]/route"
import { POST as approvalCancel } from "../approvals/[id]/cancel/route"
import { POST as approvalDecide } from "../approvals/[id]/decide/route"
import { GET as autonomyGet, POST as autonomyPost } from "../autonomy/route"
import { GET as budgetsGet, POST as budgetsPost } from "../budgets/route"
import { GET as budgetGet } from "../budgets/[id]/route"
import { GET as catalogueGet } from "../catalogue/route"
import { POST as evaluate } from "../evaluate/route"
import { GET as pausesGet, POST as pausesPost } from "../pauses/route"
import { POST as pausesLift } from "../pauses/lift/route"
import { GET as reservationsGet } from "../reservations/route"
import { POST as reservationResolve } from "../reservations/[id]/resolve/route"

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const svc = {
  listApprovals: jest.fn(),
  getApproval: jest.fn(),
  cancelApproval: jest.fn(),
  decideActionApproval: jest.fn(),
  listAutonomy: jest.fn(),
  setAutonomy: jest.fn(),
  requestCriticalChange: jest.fn(),
  confirmCriticalChange: jest.fn(),
  selfConfirmApproval: jest.fn(),
  listBudgets: jest.fn(),
  setBudgetLimit: jest.fn(),
  getBudget: jest.fn(),
  evaluateDryRun: jest.fn(),
  listPauses: jest.fn(),
  setPause: jest.fn(),
  liftPause: jest.fn(),
  listReservations: jest.fn(),
  resolveReservation: jest.fn(),
}
const listUsers = jest.fn()
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "x_1" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: {
      resolve: (k: string) =>
        k === GOVERNANCE_MODULE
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

const admin = { type: "admin", id: "user_1" }
const mutating: [
  string,
  (r: any, s: any) => Promise<unknown>,
  keyof typeof svc,
][] = [
  ["decide", approvalDecide as never, "decideActionApproval"],
  ["cancel", approvalCancel as never, "cancelApproval"],
  ["autonomy", autonomyPost as never, "setAutonomy"],
  ["budget limit", budgetsPost as never, "setBudgetLimit"],
  ["pause", pausesPost as never, "setPause"],
  ["lift pause", pausesLift as never, "liftPause"],
  ["resolve reservation", reservationResolve as never, "resolveReservation"],
  ["evaluate", evaluate as never, "evaluateDryRun"],
]

describe.each(mutating)(
  "%s needs a signed-in admin user (fail closed)",
  (_n, handler) => {
    it("answers 403 and touches no service for API keys, missing, malformed or deleted users", async () => {
      const bodies = {
        body: {
          decision: "approved",
          reason_code: "ok",
          state: "released",
        },
      }
      for (const auth_context of [
        undefined,
        {},
        { actor_type: "api-key", actor_id: "apk_1" },
        { actor_type: "user" },
        { actor_type: "user", actor_id: "bad id" },
      ]) {
        const r = res()
        await handler(req({ auth_context, ...bodies }), r)
        expect([r.statusCode, r.body.code]).toEqual([403, "forbidden"])
      }
      listUsers.mockResolvedValue([])
      const gone = res()
      await handler(req(bodies), gone)
      expect(gone.statusCode).toBe(403)
      for (const fn of Object.values(svc)) expect(fn).not.toHaveBeenCalled()
    })
  }
)

describe("approval decisions", () => {
  const body = { decision: "approved", reason_code: "evidence_ok" }

  it("validates id and strict body before deciding", async () => {
    const nf = res()
    await approvalDecide(req({ params: { id: "a/b" }, body }), nf)
    expect([nf.statusCode, nf.body.code]).toEqual([404, "approval_not_found"])
    for (const b of [
      {},
      { decision: "maybe", reason_code: "x" },
      { decision: "approved", reason_code: "Free Text!" },
      { ...body, extra: 1 },
    ]) {
      const r = res()
      await approvalDecide(req({ body: b }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.decideActionApproval).not.toHaveBeenCalled()
  })

  it("decides as the admin, only with a store scope (AG-015-08b)", async () => {
    svc.decideActionApproval.mockResolvedValue({ id: "x_1" })
    const none = res()
    await approvalDecide(req({ body }), none)
    expect([none.statusCode, none.body.code]).toEqual([400, "store_required"])
    expect(svc.decideActionApproval).not.toHaveBeenCalled()
    const r = res()
    await approvalDecide(req({ body: { ...body, store_id: "global" } }), r)
    expect(r.body).toEqual({ approval: { id: "x_1" } })
    expect(svc.decideActionApproval).toHaveBeenLastCalledWith(
      "x_1",
      body,
      admin,
      { store_id: null }
    )
    await approvalDecide(req({ body: { ...body, store_id: "s1" } }), res())
    expect(svc.decideActionApproval.mock.calls[1][3]).toEqual({
      store_id: "s1",
    })
  })

  it("maps a stale or expired approval to its 409 and rethrows unknown errors", async () => {
    svc.decideActionApproval.mockRejectedValueOnce(
      new GovernanceError("approval_not_pending", 409, "no longer pending")
    )
    const r = res()
    await approvalDecide(req({ body: { ...body, store_id: "s1" } }), r)
    expect([r.statusCode, r.body.code]).toEqual([409, "approval_not_pending"])
    svc.decideActionApproval.mockRejectedValueOnce(new Error("db"))
    await expect(
      approvalDecide(req({ body: { ...body, store_id: "s1" } }), res())
    ).rejects.toThrow("db")
    // A plain object with a status is NOT trusted as a governance error.
    svc.decideActionApproval.mockRejectedValueOnce({ code: "x", status: 409 })
    await expect(
      approvalDecide(req({ body: { ...body, store_id: "s1" } }), res())
    ).rejects.toBeDefined()
  })

  it("cancel validates id and body and passes the scope", async () => {
    const nf = res()
    await approvalCancel(req({ params: { id: "a b" } }), nf)
    expect(nf.statusCode).toBe(404)
    const bad = res()
    await approvalCancel(req({ body: { extra: 1 } }), bad)
    expect(bad.statusCode).toBe(400)
    svc.cancelApproval.mockResolvedValue({ id: "x_1", decision: "cancelled" })
    const r = res()
    await approvalCancel(req({ body: { store_id: "s1" } }), r)
    expect(svc.cancelApproval).toHaveBeenCalledWith("x_1", admin, {
      store_id: "s1",
    })
    expect(r.body.approval.decision).toBe("cancelled")
    const none = res()
    await approvalCancel(req(), none)
    expect([none.statusCode, none.body.code]).toEqual([400, "store_required"])
  })
})

describe("reservation resolve", () => {
  it("validates state and amount, then settles as the admin", async () => {
    const nf = res()
    await reservationResolve(
      req({ params: { id: "a/b" }, body: { state: "released" } }),
      nf
    )
    expect([nf.statusCode, nf.body.code]).toEqual([
      404,
      "reservation_not_found",
    ])
    for (const b of [
      {},
      { state: "reserved" },
      { state: "confirmed", amount_minor: -1 },
      { state: "confirmed", amount_minor: 1.5 },
      { state: "confirmed", amount_minor: "10" },
      { state: "released", extra: 1 },
    ]) {
      const r = res()
      await reservationResolve(req({ body: b }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.resolveReservation).not.toHaveBeenCalled()
    svc.resolveReservation.mockResolvedValue([{ id: "x_1" }])
    const ok = res()
    await reservationResolve(
      req({ body: { state: "confirmed", amount_minor: 0, store_id: "s1" } }),
      ok
    )
    expect(svc.resolveReservation).toHaveBeenCalledWith(
      "x_1",
      { state: "confirmed", amount_minor: 0 },
      admin,
      { store_id: "s1" }
    )
    expect(ok.body).toEqual({ reservations: [{ id: "x_1" }] })
  })

  it("another store's reservation is a coded 404", async () => {
    svc.resolveReservation.mockRejectedValueOnce(
      new GovernanceError("reservation_not_found", 404, "nope")
    )
    const r = res()
    await reservationResolve(
      req({ body: { state: "released", store_id: "s2" } }),
      r
    )
    expect([r.statusCode, r.body.code]).toEqual([404, "reservation_not_found"])
  })
})

describe("pauses, autonomy and budget limits", () => {
  it("activate and lift answer 201 and attribute the pause to the admin", async () => {
    svc.setPause.mockResolvedValue({ id: "p1" })
    svc.liftPause.mockResolvedValue({ id: "p1" })
    const body = { scope: "global", reason: "incident" }
    const a = res()
    await pausesPost(req({ body }), a)
    expect(a.statusCode).toBe(201)
    expect(svc.setPause).toHaveBeenCalledWith(body, admin)
    const b = res()
    await pausesLift(req({ body }), b)
    expect(b.statusCode).toBe(201)
    expect(svc.liftPause).toHaveBeenCalledWith(body, admin)
  })

  it("service refusals keep their status (e.g. lifting needs an owner decision)", async () => {
    svc.liftPause.mockRejectedValueOnce(
      new GovernanceError("pause_lift_forbidden", 403, "no")
    )
    const r = res()
    await pausesLift(req({ body: {} }), r)
    expect([r.statusCode, r.body.code]).toEqual([403, "pause_lift_forbidden"])
    svc.setPause.mockRejectedValueOnce(
      new GovernanceError("invalid_scope", 400, "bad")
    )
    const s = res()
    await pausesPost(req({ body: {} }), s)
    expect(s.statusCode).toBe(400)
  })

  it("autonomy and budget limits record the admin and map refusals", async () => {
    svc.setAutonomy.mockResolvedValue({ id: "a" })
    svc.setBudgetLimit.mockResolvedValue({ id: "b" })
    svc.requestCriticalChange.mockResolvedValue({ id: "gapr_c" })
    const a = res()
    // B168-04b: autonomy off (level 0) applies at once ...
    await autonomyPost(req({ body: { action: "x", level: 0 } }), a)
    expect([a.statusCode, a.body]).toEqual([201, { setting: { id: "a" } }])
    // ... any other level is a pending change (15 minutes, typed phrase)
    const p = res()
    await autonomyPost(req({ body: { action: "x", level: 1 } }), p)
    expect([p.statusCode, p.body]).toEqual([
      202,
      { pending_change: { id: "gapr_c" } },
    ])
    expect(svc.requestCriticalChange.mock.calls[0].slice(0, 3)).toEqual([
      "governance_change",
      { action: "x", level: 1 },
      admin,
    ])
    const r = res()
    await budgetsPost(
      req({ body: { category: "refund", decision_ref: "D-1" } }),
      r
    )
    expect(r.statusCode).toBe(202)
    expect(svc.requestCriticalChange.mock.calls[1][0]).toBe("budget_raise")
    const sim = res()
    await budgetsPost(
      req({
        body: { category: "refund", mode: "simulation", decision_ref: "D-1" },
      }),
      sim
    )
    expect(sim.statusCode).toBe(201)
    const b = res()
    await budgetsPost(req({ body: { category: "ai" } }), b)
    expect([b.statusCode, b.body]).toEqual([201, { budget: { id: "b" } }])
    expect(svc.setAutonomy.mock.calls[0][1]).toEqual(admin)
    svc.setBudgetLimit.mockRejectedValueOnce(
      new GovernanceError("owner_decision_required", 403, "needs owner")
    )
    const c = res()
    await budgetsPost(req({ body: {} }), c)
    expect([c.statusCode, c.body.code]).toEqual([
      403,
      "owner_decision_required",
    ])
    svc.requestCriticalChange.mockRejectedValueOnce(
      new GovernanceError("decision_ref_required", 400, "level 3")
    )
    const d = res()
    await autonomyPost(req({ body: {} }), d)
    expect(d.statusCode).toBe(400)
  })
})

describe("evaluate dry run", () => {
  const valid = {
    actor: { type: "agent", id: "a1" },
    action: "campaign.activate",
    store_id: "s1",
    market: "nl",
    resource: { type: "campaign", id: "c1" },
    effect_mode: "live",
    amount_minor: 100,
    currency: "eur",
    params: {},
  }

  it("rejects malformed requests without evaluating", async () => {
    for (const body of [
      {},
      { ...valid, effect_mode: "maybe" },
      { ...valid, amount_minor: -5 },
      { ...valid, currency: "EUR" },
      { ...valid, idempotency_key: "has space" },
      { ...valid, extra: 1 },
      { ...valid, actor: { type: "root", id: "a" } },
      { ...valid, data_observed_at: "yesterday" },
    ]) {
      const r = res()
      await evaluate(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.evaluateDryRun).not.toHaveBeenCalled()
  })

  it("defaults the key to dry-run and returns the evaluation", async () => {
    svc.evaluateDryRun.mockResolvedValue({ decision: "deny" })
    const r = res()
    await evaluate(req({ body: valid }), r)
    expect(svc.evaluateDryRun).toHaveBeenCalledWith({
      ...valid,
      idempotency_key: "dry-run",
    })
    expect(r.body).toEqual({ evaluation: { decision: "deny" } })
  })
})

describe("read routes", () => {
  it("approvals list: the 'global' scope maps to null and paging defaults apply", async () => {
    svc.listApprovals.mockResolvedValue([{ id: "a" }])
    const r = res()
    await approvalsList(req({ query: { store_id: "global" } }), r)
    expect(svc.listApprovals).toHaveBeenCalledWith({
      store_id: null,
      limit: 50,
      offset: 0,
    })
    expect(r.body).toEqual({ approvals: [{ id: "a" }], limit: 50, offset: 0 })
    for (const query of [
      { decision: "bogus" },
      { limit: "0" },
      { limit: "101" },
      { x: "1" },
      { store_id: "a b" },
    ]) {
      const bad = res()
      await approvalsList(req({ query }), bad)
      expect(bad.statusCode).toBe(400)
    }
  })

  it("approval and budget detail validate the id and scope", async () => {
    for (const [h, key] of [
      [approvalGet, "getApproval"],
      [budgetGet, "getBudget"],
    ] as const) {
      const nf = res()
      await h(req({ params: { id: "a/b" } }), nf)
      expect(nf.statusCode).toBe(404)
      const bad = res()
      await h(req({ query: { other: "1" } }), bad)
      expect(bad.statusCode).toBe(400)
      ;(svc as any)[key].mockResolvedValue({ id: "x_1" })
      const ok = res()
      await h(req({ query: { store_id: "s1" } }), ok)
      expect((svc as any)[key]).toHaveBeenCalledWith("x_1", { store_id: "s1" })
      const none = res()
      await h(req(), none)
      expect([none.statusCode, none.body.code]).toEqual([400, "store_required"])
      ;(svc as any)[key].mockRejectedValueOnce(
        new GovernanceError("not_found", 404, "other store")
      )
      const gone = res()
      await h(req({ query: { store_id: "s2" } }), gone)
      expect(gone.statusCode).toBe(404)
    }
  })

  it("budgets, reservations, autonomy and pauses list with validated filters", async () => {
    svc.listBudgets.mockResolvedValue([])
    await budgetsGet(req({ query: { category: "ai", mode: "real" } }), res())
    expect(svc.listBudgets).toHaveBeenCalledWith({
      category: "ai",
      mode: "real",
      limit: 50,
      offset: 0,
    })
    const bad1 = res()
    await budgetsGet(req({ query: { mode: "paper" } }), bad1)
    expect(bad1.statusCode).toBe(400)

    svc.listReservations.mockResolvedValue([])
    await reservationsGet(
      req({ query: { overrun: "true", state: "uncertain" } }),
      res()
    )
    expect(svc.listReservations.mock.calls[0][0]).toMatchObject({
      overrun: true,
      state: "uncertain",
    })
    await reservationsGet(req({ query: { overrun: "false" } }), res())
    expect(svc.listReservations.mock.calls[1][0].overrun).toBe(false)
    const bad2 = res()
    await reservationsGet(req({ query: { state: "lost" } }), bad2)
    expect(bad2.statusCode).toBe(400)

    svc.listAutonomy.mockResolvedValue([])
    await autonomyGet(req({ query: { history: "true", action: "a" } }), res())
    expect(svc.listAutonomy.mock.calls[0][0]).toMatchObject({ history: true })
    await autonomyGet(req(), res())
    expect(svc.listAutonomy.mock.calls[1][0].history).toBe(false)

    svc.listPauses.mockResolvedValue({ pauses: [] })
    const p = res()
    await pausesGet(req({ query: { active_only: "true" } }), p)
    expect(svc.listPauses).toHaveBeenCalledWith({
      active_only: true,
      history: false,
      limit: 50,
      offset: 0,
    })
    expect(p.body).toEqual({ pauses: [] })
    const bad3 = res()
    await pausesGet(req({ query: { active_only: "yes" } }), bad3)
    expect(bad3.statusCode).toBe(400)
  })

  it("catalogue is read-only and names the policy version", () => {
    const r = res()
    catalogueGet(req(), r)
    expect(r.body.policy_version).toEqual(expect.any(String))
  })
})
