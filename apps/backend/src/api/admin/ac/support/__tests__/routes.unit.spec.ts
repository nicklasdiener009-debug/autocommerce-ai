import { SupportError } from "../../../../../modules/support/errors"
import { SUPPORT_MODULE } from "../../../../../modules/support"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import {
  MANUAL_ESCALATION_REASONS,
  DRAFT_REJECT_REASONS,
} from "../../../../../lib/support/types"
import {
  actorOf,
  analyticsQuery,
  identityDeps,
  knowledgeBody,
  orderFacts,
  pathId,
  requireUser,
  sendError,
  storeScope,
  MAX_ANALYTICS_WINDOW_MS,
  caseBody,
} from "../shared"
import { GET as listCases, POST as createCase } from "../cases/route"
import { GET as getCase } from "../cases/[id]/route"
import { POST as classify } from "../cases/[id]/classify/route"
import { POST as escalate } from "../cases/[id]/escalate/route"
import { POST as identity } from "../cases/[id]/identity/route"
import { POST as notes } from "../cases/[id]/notes/route"
import { POST as drafts } from "../cases/[id]/drafts/route"
import { POST as approveDraft } from "../cases/[id]/drafts/[message_id]/approve/route"
import { POST as rejectDraft } from "../cases/[id]/drafts/[message_id]/reject/route"
import {
  GET as listKnowledge,
  POST as createKnowledge,
} from "../knowledge/route"
import { POST as approveKnowledge } from "../knowledge/[id]/approve/route"
import { POST as retireKnowledge } from "../knowledge/[id]/retire/route"
import { GET as analytics } from "../analytics/route"

const pipeline = {
  classifyCase: jest.fn(),
  generateDraft: jest.fn(),
  verifyCaseIdentity: jest.fn(),
}
const loadSupportAnalytics = jest.fn()
jest.mock("../../../../../lib/support/pipeline", () => ({
  classifyCase: (...a: unknown[]) => pipeline.classifyCase(...a),
  generateDraft: (...a: unknown[]) => pipeline.generateDraft(...a),
  verifyCaseIdentity: (...a: unknown[]) => pipeline.verifyCaseIdentity(...a),
}))
jest.mock("../../../../../lib/support/analytics", () => ({
  loadSupportAnalytics: (...a: unknown[]) => loadSupportAnalytics(...a),
}))
jest.mock("../../../../../lib/support/tools", () => ({
  medusaOrderFacts: () => ({ facts: true }),
}))
jest.mock("../../../../../lib/support/identity", () => ({
  medusaOrderForCart: () => "orderForCart",
}))

const svc = {
  listCases: jest.fn(),
  createCase: jest.fn(),
  getCase: jest.fn(),
  escalateCase: jest.fn(),
  addInternalNote: jest.fn(),
  approveDraft: jest.fn(),
  rejectDraft: jest.fn(),
  listKnowledge: jest.fn(),
  createKnowledgeDraft: jest.fn(),
  approveKnowledge: jest.fn(),
  retireKnowledge: jest.fn(),
}
const users = { listUsers: jest.fn() }
const channels = { listSalesChannels: jest.fn() }
const orderAccess = { resolveAccess: jest.fn() }
const query = { graph: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const NONE = Symbol("none")
const req = (
  over: Record<string, unknown> = {},
  header: string | symbol = "store_1"
) =>
  ({
    params: { id: "case_1", message_id: "msg_1" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    get: (h: string) =>
      h === "x-ac-store-id" && header !== NONE ? (header as string) : undefined,
    scope: {
      resolve: (k: string) =>
        ({
          [SUPPORT_MODULE]: svc,
          user: users,
          sales_channel: channels,
          [ORDER_ACCESS_MODULE]: orderAccess,
          query,
        })[k],
    },
    ...over,
  }) as any
const apiKey = { actor_type: "api-key", actor_id: "apk_1" }

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  channels.listSalesChannels.mockResolvedValue([{ id: "store_1" }])
})

describe("store scope", () => {
  it("400 without or with a malformed header, 404 for an unknown store", async () => {
    for (const h of [NONE, "", "a b", "x".repeat(129)]) {
      const r = res()
      expect(await storeScope(req({}, h), r)).toBeUndefined()
      expect(r.statusCode).toBe(400)
      expect(r.body.code).toBe("store_scope_required")
    }
    expect(channels.listSalesChannels).not.toHaveBeenCalled()
    channels.listSalesChannels.mockResolvedValue([])
    const r = res()
    expect(await storeScope(req(), r)).toBeUndefined()
    expect(r.statusCode).toBe(404)
    expect(r.body.code).toBe("store_not_found")
  })

  it("every route refuses before touching the module when the store is missing", async () => {
    const body = { language: "nl", channel: "email", body: "hi" }
    const routes: [any, Record<string, unknown>][] = [
      [listCases, {}],
      [createCase, { body }],
      [getCase, {}],
      [classify, {}],
      [escalate, { body: { reasons: ["manual_review"] } }],
      [identity, { body: { order_ref: "a", token: "b" } }],
      [notes, { body: { body: "x" } }],
      [drafts, {}],
      [listKnowledge, {}],
      [analytics, {}],
    ]
    for (const [route, over] of routes) {
      const r = res()
      await route(req(over, NONE), r)
      expect(r.statusCode).toBe(400)
    }
    for (const f of [
      ...Object.values(svc),
      ...Object.values(pipeline),
      loadSupportAnalytics,
    ])
      expect(f).not.toHaveBeenCalled()
  })
})

describe("identity of the caller", () => {
  it("actorOf: user is admin, API key is system with a prefixed id, missing id is unknown", () => {
    expect(actorOf(req())).toEqual({ type: "admin", id: "user_1" })
    expect(actorOf(req({ auth_context: apiKey }))).toEqual({
      type: "system",
      id: "api_key:apk_1",
    })
    expect(actorOf(req({ auth_context: undefined }))).toEqual({
      type: "system",
      id: "api_key:unknown",
    })
    expect(
      actorOf(req({ auth_context: { actor_type: "user", actor_id: "" } }))
    ).toEqual({ type: "admin", id: "unknown" })
  })

  it("requireUser: 403 for API key, anonymous, bad id, deleted user", async () => {
    for (const auth_context of [
      apiKey,
      undefined,
      { actor_type: "user", actor_id: "a b" },
      { actor_type: "user" },
    ]) {
      const r = res()
      expect(await requireUser(req({ auth_context }), r)).toBeUndefined()
      expect(r.statusCode).toBe(403)
    }
    users.listUsers.mockResolvedValue([])
    const r = res()
    expect(await requireUser(req(), r)).toBeUndefined()
    expect(r.statusCode).toBe(403)
  })

  it("decisions (approve/reject draft, approve/retire knowledge) need a user and run no module call otherwise", async () => {
    const rejectBody = { reason: DRAFT_REJECT_REASONS[0] }
    const cases: [any, Record<string, unknown>][] = [
      [approveDraft, {}],
      [rejectDraft, { body: rejectBody }],
      [approveKnowledge, {}],
      [retireKnowledge, {}],
    ]
    for (const [route, over] of cases) {
      const r = res()
      await route(req({ auth_context: apiKey, ...over }), r)
      expect(r.statusCode).toBe(403)
    }
    for (const f of Object.values(svc)) expect(f).not.toHaveBeenCalled()
    // 403 is answered before the store lookup too
    expect(channels.listSalesChannels).not.toHaveBeenCalled()
  })
})

describe("helpers", () => {
  it("pathId accepts route ids only", () => {
    expect(pathId("a_B-1")).toBe("a_B-1")
    for (const v of [undefined, "", "a b", "../x", "x".repeat(129)])
      expect(pathId(v as any)).toBeUndefined()
  })

  it("sendError maps SupportError, rethrows others", () => {
    const r = res()
    sendError(r, new SupportError("case_not_found", 404, "no"))
    expect(r.statusCode).toBe(404)
    expect(r.body).toEqual({ code: "case_not_found", message: "no" })
    expect(() => sendError(res(), new Error("x"))).toThrow("x")
  })

  it("identityDeps wires order access and the cart lookup; orderFacts wraps the query", async () => {
    orderAccess.resolveAccess.mockResolvedValue("ok")
    const d = identityDeps(req())
    expect(await d.resolveAccess("ref", "tok")).toBe("ok")
    expect(orderAccess.resolveAccess).toHaveBeenCalledWith("ref", "tok")
    expect(d.orderForCart).toBe("orderForCart")
    expect(orderFacts(req())).toEqual({ facts: true })
  })

  it("analytics window: default 30 days, rejects inverted, zero, and >366 day spans", () => {
    const ok = analyticsQuery.parse({
      from: "2026-01-01T00:00:00Z",
      to: "2026-01-31T00:00:00Z",
    }) as any
    expect(ok.to.getTime() - ok.from.getTime()).toBe(30 * 86400000)
    const d = analyticsQuery.parse({}) as any
    expect(Math.round((d.to.getTime() - d.from.getTime()) / 86400000)).toBe(30)
    for (const q of [
      { from: "2026-02-01T00:00:00Z", to: "2026-01-01T00:00:00Z" },
      { from: "2026-01-01T00:00:00Z", to: "2026-01-01T00:00:00Z" },
      { from: "2025-01-01T00:00:00Z", to: "2026-01-03T00:00:00Z" },
      { from: "yesterday" },
      { from: "2026-01-01T00:00:00" }, // no offset
      { extra: 1 },
    ])
      expect(analyticsQuery.safeParse(q).success).toBe(false)
    const edge = analyticsQuery.safeParse({
      from: "2025-01-01T00:00:00Z",
      to: new Date(
        Date.parse("2025-01-01T00:00:00Z") + MAX_ANALYTICS_WINDOW_MS
      ).toISOString(),
    })
    expect(edge.success).toBe(true)
  })

  it("case and knowledge bodies: trimmed, length-capped, strict", () => {
    const base = { language: "nl", channel: "email", body: "  hello  " }
    expect(caseBody.parse(base).body).toBe("hello")
    for (const bad of [
      { ...base, body: "   " },
      { ...base, body: "x".repeat(10001) },
      { ...base, language: "fr" },
      { ...base, market: "NL" },
      { ...base, x: 1 },
    ])
      expect(caseBody.safeParse(bad).success).toBe(false)
    const k = {
      key: "returns_policy",
      language: "nl",
      body: "b",
      source: "s",
      owner: "o",
      effective_from: "2026-12-12T00:00:00Z",
    }
    expect(knowledgeBody.parse(k).all_stores).toBe(false)
    for (const bad of [
      { ...k, key: "Bad" },
      { ...k, key: "a" },
      { ...k, effective_from: "2026-12-12" },
      { ...k, source: " " },
    ])
      expect(knowledgeBody.safeParse(bad).success).toBe(false)
  })
})

describe("cases", () => {
  it("list passes store, filters and paging separately", async () => {
    svc.listCases.mockResolvedValue({ cases: [], count: 0 })
    let r = res()
    await listCases(req({ query: { status: "open", limit: "5" } }), r)
    expect(svc.listCases).toHaveBeenCalledWith(
      "store_1",
      { status: "open" },
      { limit: 5, offset: 0 }
    )
    for (const query of [
      { status: "nope" },
      { limit: "0" },
      { limit: "101" },
      { x: "1" },
    ]) {
      r = res()
      await listCases(req({ query }), r)
      expect(r.statusCode).toBe(400)
    }
  })

  it("create: 201, actor and store passed, bad body 400", async () => {
    svc.createCase.mockResolvedValue({ id: "c" })
    let r = res()
    await createCase(
      req({ body: { language: "de", channel: "chat", body: "x" } }),
      r
    )
    expect(r.statusCode).toBe(201)
    expect(svc.createCase.mock.calls[0][0]).toBe("store_1")
    expect(svc.createCase.mock.calls[0][2]).toEqual({
      type: "admin",
      id: "user_1",
    })
    r = res()
    await createCase(req({ body: { language: "de" } }), r)
    expect(r.statusCode).toBe(400)
  })

  it("get: a case of another store answers the module's 404", async () => {
    svc.getCase.mockRejectedValue(
      new SupportError("case_not_found", 404, "nope")
    )
    let r = res()
    await getCase(req(), r)
    expect(svc.getCase).toHaveBeenCalledWith("store_1", "case_1")
    expect(r.statusCode).toBe(404)
    r = res()
    await getCase(req({ params: { id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
  })

  it("classify and drafts take an empty body only", async () => {
    pipeline.classifyCase.mockResolvedValue({ id: "case_1" })
    pipeline.generateDraft.mockResolvedValue({ draft: 1 })
    for (const route of [classify, drafts]) {
      const r = res()
      await route(req({ body: { force: true } }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(pipeline.classifyCase).not.toHaveBeenCalled()
    let r = res()
    await classify(req(), r)
    expect(r.body).toEqual({ case: { id: "case_1" } })
    r = res()
    await drafts(req(), r)
    expect(r.statusCode).toBe(201)
    pipeline.generateDraft.mockRejectedValue(
      new SupportError("draft_blocked", 409, "prohibited")
    )
    r = res()
    await drafts(req(), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe("draft_blocked")
  })

  it("escalate: only the fixed reason codes, at least one", async () => {
    for (const body of [
      {},
      { reasons: [] },
      { reasons: ["because"] },
      { reasons: [...MANUAL_ESCALATION_REASONS, "manual_review"] },
    ]) {
      const r = res()
      await escalate(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    svc.escalateCase.mockResolvedValue({ id: "case_1" })
    const r = res()
    await escalate(req({ body: { reasons: ["manual_review"] } }), r)
    expect(svc.escalateCase.mock.calls[0].slice(0, 3)).toEqual([
      "store_1",
      "case_1",
      ["manual_review"],
    ])
  })

  it("identity: token is passed through and never echoed; limits enforced", async () => {
    for (const body of [
      {},
      { order_ref: "", token: "t" },
      { order_ref: "x".repeat(65), token: "t" },
      { order_ref: "o", token: "t".repeat(257) },
      { order_ref: "o", token: "t", extra: 1 },
    ]) {
      const r = res()
      await identity(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    pipeline.verifyCaseIdentity.mockResolvedValue({ verified: false })
    const r = res()
    await identity(
      req({ body: { order_ref: "ord", token: "SECRET-TOKEN" } }),
      r
    )
    expect(JSON.stringify(r.body)).not.toContain("SECRET-TOKEN")
    expect(pipeline.verifyCaseIdentity.mock.calls[0][4]).toEqual({
      order_ref: "ord",
      token: "SECRET-TOKEN",
    })
  })

  it("notes: 201, body trimmed and required", async () => {
    for (const body of [{}, { body: "  " }, { body: "x", y: 1 }]) {
      const r = res()
      await notes(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    svc.addInternalNote.mockResolvedValue({ id: "m" })
    const r = res()
    await notes(req({ body: { body: " note " } }), r)
    expect(r.statusCode).toBe(201)
    expect(svc.addInternalNote.mock.calls[0][2]).toBe("note")
  })
})

describe("drafts and knowledge decisions", () => {
  it("approve draft: verified user id, bad ids 404, body must be empty", async () => {
    svc.approveDraft.mockResolvedValue({ id: "msg_1" })
    let r = res()
    await approveDraft(req(), r)
    expect(svc.approveDraft).toHaveBeenCalledWith(
      "store_1",
      "case_1",
      "msg_1",
      "user_1",
      { self_confirmed: false }
    )
    // B168-04b: a password that fails the step-up answers 401, decides nothing
    svc.approveDraft.mockClear()
    r = res()
    await approveDraft(req({ body: { password: "wrong" } }), r)
    expect([r.statusCode, r.body.code]).toEqual([401, "step_up_failed"])
    expect(svc.approveDraft).not.toHaveBeenCalled()
    r = res()
    await approveDraft(req({ params: { id: "case_1", message_id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await approveDraft(req({ body: { send: true } }), r)
    expect(r.statusCode).toBe(400)
  })

  it("reject draft: reason must be a known code; the module result is passed through", async () => {
    let r = res()
    await rejectDraft(req({ body: { reason: "dislike" } }), r)
    expect(r.statusCode).toBe(400)
    svc.rejectDraft.mockResolvedValue({ escalated: true })
    r = res()
    await rejectDraft(req({ body: { reason: DRAFT_REJECT_REASONS[0] } }), r)
    expect(r.body).toEqual({ escalated: true })
    expect(svc.rejectDraft).toHaveBeenCalledWith(
      "store_1",
      "case_1",
      "msg_1",
      DRAFT_REJECT_REASONS[0],
      "user_1"
    )
  })

  it("knowledge: approve and retire pass the verified user; bad ids 404", async () => {
    svc.approveKnowledge.mockResolvedValue({ id: "k" })
    svc.retireKnowledge.mockResolvedValue({ id: "k" })
    for (const [route, fn] of [
      [approveKnowledge, svc.approveKnowledge],
      [retireKnowledge, svc.retireKnowledge],
    ] as const) {
      let r = res()
      await route(req({ params: { id: "k_1" } }), r)
      expect(fn).toHaveBeenCalledWith("store_1", "k_1", "user_1")
      r = res()
      await route(req({ params: { id: "a b" } }), r)
      expect(r.statusCode).toBe(404)
    }
    svc.approveKnowledge.mockRejectedValue(
      new SupportError("knowledge_not_found", 404, "other store")
    )
    const r = res()
    await approveKnowledge(req({ params: { id: "k_2" } }), r)
    expect(r.statusCode).toBe(404)
  })

  it("knowledge create: store-bound unless all_stores, no user needed (a draft grounds nothing)", async () => {
    const k = {
      key: "returns_policy",
      language: "nl",
      body: "b",
      source: "s",
      owner: "o",
      effective_from: "2026-12-12T00:00:00Z",
    }
    svc.createKnowledgeDraft.mockResolvedValue({ id: "k" })
    let r = res()
    await createKnowledge(req({ auth_context: apiKey, body: k }), r)
    expect(r.statusCode).toBe(201)
    expect(svc.createKnowledgeDraft.mock.calls[0][0]).toMatchObject({
      store_id: "store_1",
    })
    expect("all_stores" in svc.createKnowledgeDraft.mock.calls[0][0]).toBe(
      false
    )
    r = res()
    await createKnowledge(req({ body: { ...k, all_stores: true } }), r)
    expect(svc.createKnowledgeDraft.mock.calls[1][0].store_id).toBeNull()
  })

  it("knowledge list: validated filters, paging", async () => {
    svc.listKnowledge.mockResolvedValue({ items: [] })
    let r = res()
    await listKnowledge(
      req({ query: { status: "approved", key: "returns_policy" } }),
      r
    )
    expect(svc.listKnowledge).toHaveBeenCalledWith(
      "store_1",
      { status: "approved", key: "returns_policy" },
      { limit: 50, offset: 0 }
    )
    r = res()
    await listKnowledge(req({ query: { key: "Bad Key" } }), r)
    expect(r.statusCode).toBe(400)
  })
})

describe("analytics route", () => {
  it("invalid window is 400, valid goes to the loader with the store", async () => {
    let r = res()
    await analytics(
      req({
        query: { from: "2025-01-01T00:00:00Z", to: "2026-06-01T00:00:00Z" },
      }),
      r
    )
    expect(r.statusCode).toBe(400)
    expect(loadSupportAnalytics).not.toHaveBeenCalled()
    loadSupportAnalytics.mockResolvedValue({ cases: 3 })
    r = res()
    await analytics(req(), r)
    expect(r.body).toEqual({ analytics: { cases: 3 } })
    expect(loadSupportAnalytics.mock.calls[0][1]).toBe("store_1")
  })
})
