import { MarketingOpsError } from "../../../../../modules/marketing-ops"

const flows = {
  activateFlow: jest.fn(),
  updateBudgetFlow: jest.fn(),
  resumeFlow: jest.fn(),
  pauseFlow: jest.fn(),
  stepCampaign: jest.fn(),
  adminReconcileFlow: jest.fn(),
  syncCampaignFlow: jest.fn(),
  signupFlow: jest.fn(),
}
jest.mock("../../../../../workflows/marketing-ops/flows", () => ({
  activateFlow: (...a: unknown[]) => flows.activateFlow(...a),
  updateBudgetFlow: (...a: unknown[]) => flows.updateBudgetFlow(...a),
  resumeFlow: (...a: unknown[]) => flows.resumeFlow(...a),
  pauseFlow: (...a: unknown[]) => flows.pauseFlow(...a),
  stepCampaign: (...a: unknown[]) => flows.stepCampaign(...a),
  adminReconcileFlow: (...a: unknown[]) => flows.adminReconcileFlow(...a),
  syncCampaignFlow: (...a: unknown[]) => flows.syncCampaignFlow(...a),
  signupFlow: (...a: unknown[]) => flows.signupFlow(...a),
  defaultAdapterId: (c: string) => `mock_${c}`,
}))

import { POST as activate } from "../campaigns/[id]/activate/route"
import { POST as approve } from "../campaigns/[id]/approve/route"
import { POST as budget } from "../campaigns/[id]/budget/route"
import { POST as pause } from "../campaigns/[id]/pause/route"
import { POST as resolveReconcile } from "../campaigns/[id]/reconcile/resolve/route"
import { POST as resume } from "../campaigns/[id]/resume/route"
import { POST as sync } from "../campaigns/[id]/sync/route"
import { POST as signups } from "../consent/signups/route"
import { POST as consentStatus } from "../consent/status/route"
import { GET as campaignsGet, POST as campaignsPost } from "../campaigns/route"
import { actorOf, pathId, sendError, STORE_HEADER } from "../shared"

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const listUsers = jest.fn()
const listSalesChannels = jest.fn()
const ops = {
  findCampaigns: jest.fn(),
  createCampaign: jest.fn(),
  consentStatuses: jest.fn(),
  suppressedKeys: jest.fn(),
}
const scope = {
  resolve: (k: string) => {
    if (k === "user") return { listUsers }
    if (k === "sales_channel") return { listSalesChannels }
    if (k === "marketing_ops") return ops
    throw new Error(`not registered: ${k}`)
  },
}
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "c_1" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    get: (h: string) => (h === STORE_HEADER ? "store_1" : undefined),
    scope,
    ...over,
  }) as any

beforeEach(() => {
  jest.resetAllMocks()
  listUsers.mockResolvedValue([{ id: "user_1" }])
  listSalesChannels.mockResolvedValue([{ id: "store_1" }])
})

describe("shared helpers", () => {
  it("an admin user acts as admin; any other credential acts as a system actor", () => {
    expect(actorOf(req())).toEqual({ type: "admin", id: "user_1" })
    expect(
      actorOf(req({ auth_context: { actor_type: "api-key", actor_id: "k1" } }))
    ).toEqual({
      type: "system",
      id: "api_key:k1",
    })
    expect(actorOf(req({ auth_context: undefined }))).toEqual({
      type: "system",
      id: "api_key:unknown",
    })
    // A user without an id is not trusted as an admin identity.
    expect(actorOf(req({ auth_context: { actor_type: "user" } })).id).toBe(
      "unknown"
    )
  })

  it("pathId rejects malformed ids with 404", () => {
    const r = res()
    expect(pathId(req({ params: { id: "a/b" } }), r)).toBeUndefined()
    expect(r.statusCode).toBe(404)
    expect(pathId(req({ params: {} }), res())).toBeUndefined()
    expect(pathId(req(), res())).toBe("c_1")
  })

  it("sendError carries the approval request id of a governance block and hides other errors", () => {
    const r = res()
    const e: any = new MarketingOpsError("approval_required", 403, "m")
    e.authorization = {
      decision: "require_approval",
      approval_request_id: "ar1",
    }
    sendError(r, e)
    expect(r.body).toEqual({
      code: "approval_required",
      message: "m",
      approval_request_id: "ar1",
    })
    const plain = res()
    sendError(plain, new MarketingOpsError("x", 409, "y"))
    expect(plain.body).not.toHaveProperty("approval_request_id")
    expect(() => sendError(res(), new Error("boom"))).toThrow("boom")
  })
})

describe("store scope (every route)", () => {
  it("needs a well-formed x-ac-store-id header that names a known store", async () => {
    for (const header of [undefined, "", "bad id", "a/b"]) {
      const r = res()
      await approve(req({ get: () => header }), r)
      expect([r.statusCode, r.body.code]).toEqual([400, "store_scope_required"])
    }
    listSalesChannels.mockResolvedValue([])
    const r = res()
    await approve(req(), r)
    expect([r.statusCode, r.body.code]).toEqual([404, "store_not_found"])
    expect(flows.stepCampaign).not.toHaveBeenCalled()
  })
})

const decisionRoutes: [
  string,
  (r: any, s: any) => Promise<unknown>,
  keyof typeof flows,
  Record<string, unknown>,
][] = [
  ["approve", approve as never, "stepCampaign", {}],
  ["budget", budget as never, "updateBudgetFlow", { daily_minor: 100 }],
  ["resume", resume as never, "resumeFlow", {}],
  ["activate", activate as never, "activateFlow", {}],
  [
    "reconcile resolve",
    resolveReconcile as never,
    "adminReconcileFlow",
    { state: "failed", evidence_ref: "t" },
  ],
  [
    "consent signup",
    signups as never,
    "signupFlow",
    { address: "a@b.nl", source: "signup_form", evidence_ref: "e" },
  ],
]

describe.each(decisionRoutes)(
  "%s is a decision route (fail closed)",
  (_n, h, flow, body) => {
    it("API keys, malformed actors and deleted users get 403 before any flow runs", async () => {
      for (const auth_context of [
        undefined,
        { actor_type: "api-key", actor_id: "apk_1" },
        { actor_type: "user" },
        { actor_type: "user", actor_id: "bad id" },
      ]) {
        const r = res()
        await h(req({ auth_context, body }), r)
        expect([r.statusCode, r.body.code]).toEqual([403, "forbidden"])
      }
      listUsers.mockResolvedValue([])
      const gone = res()
      await h(req({ body }), gone)
      expect(gone.statusCode).toBe(403)
      expect(flows[flow]).not.toHaveBeenCalled()
    })

    it("a bad id is 404 and an unknown body key is 400", async () => {
      if (flow !== "signupFlow") {
        const nf = res()
        await h(req({ params: { id: "a/b" }, body }), nf)
        expect(nf.statusCode).toBe(404)
      }
      const bad = res()
      await h(req({ body: { ...body, rogue: 1 } }), bad)
      expect(bad.statusCode).toBe(400)
      expect(flows[flow]).not.toHaveBeenCalled()
    })
  }
)

describe("activate", () => {
  const ok = {
    campaign: { id: "c_1" },
    outcome: "active",
    mock_sends: 3,
  }

  it("reports the simulated outcome", async () => {
    flows.activateFlow.mockResolvedValue(ok)
    const r = res()
    await activate(req({ body: { approval_id: "ap1" } }), r)
    expect(flows.activateFlow.mock.calls[0][1]).toBe("c_1")
    expect(flows.activateFlow.mock.calls[0][2]).toEqual({ approval_id: "ap1" })
    expect(flows.activateFlow.mock.calls[0][0]).toMatchObject({
      store_id: "store_1",
      actor: { type: "admin", id: "user_1" },
    })
    expect(r.body).toEqual({
      campaign: { id: "c_1" },
      outcome: "active",
      mock_sends: 3,
      label: "SIMULATED",
    })
    flows.activateFlow.mockResolvedValue({ campaign: {}, outcome: "retry" })
    const n = res()
    await activate(req(), n)
    expect(n.body.mock_sends).toBeNull()
  })

  it("a governance block is a 403 with reasons and the approval request id, never a 200", async () => {
    flows.activateFlow.mockResolvedValue({
      campaign: { id: "c_1" },
      outcome: "blocked",
      authorization: {
        decision: "require_approval",
        reasons: ["high_risk"],
        approval_request_id: "ar7",
      },
    })
    const r = res()
    await activate(req(), r)
    expect(r.statusCode).toBe(403)
    expect(r.body).toMatchObject({
      code: "approval_required",
      reasons: ["high_risk"],
      approval_request_id: "ar7",
    })
    flows.activateFlow.mockResolvedValue({
      campaign: {},
      outcome: "blocked",
      authorization: { decision: "deny", reasons: ["over_cap"] },
    })
    const d = res()
    await activate(req(), d)
    expect([d.statusCode, d.body.code]).toEqual([403, "governance_denied"])
    expect(d.body).not.toHaveProperty("approval_request_id")
  })

  it("flow errors keep their status and unknown ones propagate", async () => {
    flows.activateFlow.mockRejectedValueOnce(
      new MarketingOpsError("reconciliation_required", 409, "reconcile first")
    )
    const r = res()
    await activate(req(), r)
    expect([r.statusCode, r.body.code]).toEqual([
      409,
      "reconciliation_required",
    ])
    flows.activateFlow.mockRejectedValueOnce(new Error("db"))
    await expect(activate(req(), res())).rejects.toThrow("db")
  })
})

describe("budget, resume, pause, sync, approve", () => {
  it("budget needs a valid daily amount and passes the approval id through", async () => {
    for (const body of [
      {},
      { daily_minor: -1 },
      { daily_minor: 1.5 },
      { daily_minor: "10" },
    ]) {
      const r = res()
      await budget(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(flows.updateBudgetFlow).not.toHaveBeenCalled()
    flows.updateBudgetFlow.mockResolvedValue({ id: "c_1" })
    const r = res()
    await budget(req({ body: { daily_minor: 500, approval_id: "ap1" } }), r)
    expect(flows.updateBudgetFlow.mock.calls[0].slice(1)).toEqual([
      "c_1",
      { daily_minor: 500, approval_id: "ap1" },
    ])
    expect(r.body).toEqual({ campaign: { id: "c_1" } })
  })

  it("a blocked budget change or resume answers 403 with the governance code", async () => {
    const e: any = new MarketingOpsError(
      "approval_required",
      403,
      "governance answered require_approval"
    )
    e.authorization = {
      decision: "require_approval",
      approval_request_id: "ar2",
    }
    flows.updateBudgetFlow.mockRejectedValueOnce(e)
    const r = res()
    await budget(req({ body: { daily_minor: 5 } }), r)
    expect([r.statusCode, r.body.approval_request_id]).toEqual([403, "ar2"])
    flows.resumeFlow.mockRejectedValueOnce(
      new MarketingOpsError("governance_denied", 403, "x")
    )
    const d = res()
    await resume(req(), d)
    expect([d.statusCode, d.body.code]).toEqual([403, "governance_denied"])
  })

  it("pause is NOT restricted to admin users: an API key may stop spend", async () => {
    flows.pauseFlow.mockResolvedValue({ id: "c_1", status: "paused" })
    const r = res()
    await pause(
      req({ auth_context: { actor_type: "api-key", actor_id: "k1" } }),
      r
    )
    expect(r.statusCode).toBe(200)
    expect(flows.pauseFlow.mock.calls[0][0].actor).toEqual({
      type: "system",
      id: "api_key:k1",
    })
    // Still scoped and strict.
    const bad = res()
    await pause(req({ body: { x: 1 } }), bad)
    expect(bad.statusCode).toBe(400)
    const noStore = res()
    await pause(req({ get: () => undefined }), noStore)
    expect(noStore.statusCode).toBe(400)
  })

  it("approve and resume run the right step; sync runs as the caller", async () => {
    flows.stepCampaign.mockResolvedValue({ id: "c_1" })
    await approve(req(), res())
    expect(flows.stepCampaign.mock.calls[0].slice(1)).toEqual([
      "c_1",
      "approve",
    ])
    flows.resumeFlow.mockResolvedValue({ id: "c_1" })
    await resume(req({ body: { approval_id: "a1" } }), res())
    expect(flows.resumeFlow.mock.calls[0].slice(1)).toEqual([
      "c_1",
      { approval_id: "a1" },
    ])
    flows.syncCampaignFlow.mockResolvedValue({ findings: [] })
    const s = res()
    await sync(
      req({ auth_context: { actor_type: "api-key", actor_id: "k" } }),
      s
    )
    expect(s.body).toEqual({ sync: { findings: [] } })
  })
})

describe("campaign list and create", () => {
  it("lists with the store scope and validated filters", async () => {
    ops.findCampaigns.mockResolvedValue({ campaigns: [], count: 0 })
    const r = res()
    await campaignsGet(req({ query: { status: "active", plan_id: "p1" } }), r)
    expect(ops.findCampaigns.mock.calls[0][0]).toBe("store_1")
    expect(ops.findCampaigns.mock.calls[0][1]).toEqual({
      status: ["active"],
      plan_id: "p1",
    })
    for (const query of [{ status: "bogus" }, { limit: "0" }, { stray: "1" }]) {
      const bad = res()
      await campaignsGet(req({ query }), bad)
      expect(bad.statusCode).toBe(400)
    }
    const none = res()
    await campaignsGet(req({ get: () => undefined }), none)
    expect(none.statusCode).toBe(400)
    expect(ops.findCampaigns).toHaveBeenCalledTimes(1)
  })

  it("creating binds the channel's mock adapter, never a caller-chosen one", async () => {
    const body = {
      plan_id: "p1",
      channel: "meta_ads",
      name: "n",
      daily_minor: 100,
      currency: "eur",
      start_day: "2026-03-10",
      end_day: "2026-03-11",
      creative_ids: ["cr1"],
      idempotency_key: "idem-12345",
    }
    ops.createCampaign.mockResolvedValue({
      campaign: { id: "c" },
      created: true,
    })
    const r = res()
    await campaignsPost(req({ body: { ...body, adapter_id: "live_meta" } }), r)
    expect(r.statusCode).toBe(400)
    const ok = res()
    await campaignsPost(req({ body }), ok)
    expect(ok.statusCode).toBe(201)
    expect(ops.createCampaign.mock.calls[0][1].adapter_id).toBe("mock_meta_ads")
    expect(ok.body).toEqual({ campaign: { id: "c" }, created: true })
  })
})

describe("consent status", () => {
  const key = `msub_${"a".repeat(64)}`

  it("is scoped to the store, validates keys and says whether consent is simulated", async () => {
    for (const body of [
      {},
      { subject_keys: [] },
      { subject_keys: ["a@b.nl"] },
    ]) {
      const r = res()
      await consentStatus(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    ops.consentStatuses.mockResolvedValue(new Map([[key, "confirmed"]]))
    ops.suppressedKeys.mockResolvedValue(new Set())
    const r = res()
    await consentStatus(req({ body: { subject_keys: [key, key] } }), r)
    expect(r.statusCode).toBe(200)
    expect(r.body.simulated).toBe(true)
    expect(r.body.subjects).toEqual([
      { subject_key: key, consent: "confirmed", suppressed: false },
    ])
    expect(ops.consentStatuses.mock.calls[0].slice(0, 3)).toEqual([
      "store_1",
      [key, key],
      "marketing_email",
    ])
  })

  it("reports a suppressed or unknown subject as not consented", async () => {
    ops.consentStatuses.mockResolvedValue(new Map())
    ops.suppressedKeys.mockResolvedValue(new Set([key]))
    const r = res()
    await consentStatus(req({ body: { subject_keys: [key] } }), r)
    expect(r.body.subjects[0]).toEqual({
      subject_key: key,
      consent: null,
      suppressed: true,
    })
  })
})
