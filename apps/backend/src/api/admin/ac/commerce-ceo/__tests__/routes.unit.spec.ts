import { CommerceCeoError } from "../../../../../lib/commerce-ceo/errors"
import { COMMERCE_CEO_MODULE } from "../../../../../modules/commerce-ceo"

const storeExists = jest.fn()
const readBusinessState = jest.fn()
const runOperatingCycle = jest.fn()
const generateReport = jest.fn()
jest.mock("../../../../../workflows/commerce-ceo/sources", () => ({
  storeExists: (...a: unknown[]) => storeExists(...a),
  readBusinessState: (...a: unknown[]) => readBusinessState(...a),
}))
jest.mock("../../../../../workflows/commerce-ceo/workflow", () => ({
  runOperatingCycle: (...a: unknown[]) => runOperatingCycle(...a),
}))
jest.mock("../../../../../workflows/commerce-ceo/reports", () => ({
  generateReport: (...a: unknown[]) => generateReport(...a),
}))

import { GET as agents } from "../agents/route"
import { GET as cyclesGet, POST as cyclesPost } from "../cycles/route"
import { GET as cycleGet } from "../cycles/[id]/route"
import { GET as decisionsGet } from "../decisions/route"
import { GET as decisionGet } from "../decisions/[id]/route"
import { GET as learningGet } from "../learning/route"
import { POST as learningDecide } from "../learning/[id]/decide/route"
import {
  GET as objectivesGet,
  POST as objectivesPost,
} from "../objectives/route"
import { GET as reportsGet, POST as reportsPost } from "../reports/route"
import { GET as reportGet } from "../reports/[id]/route"
import { GET as stateGet } from "../state/route"

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const svc = {
  listCycles: jest.fn(),
  getCycle: jest.fn(),
  listDecisions: jest.fn(),
  getDecision: jest.fn(),
  listLearning: jest.fn(),
  decideProposal: jest.fn(),
  listObjectives: jest.fn(),
  setObjective: jest.fn(),
  listReports: jest.fn(),
  getReport: jest.fn(),
}
const listUsers = jest.fn()
const scope = {
  resolve: (k: string) =>
    k === COMMERCE_CEO_MODULE ? svc : k === "user" ? { listUsers } : undefined,
}
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "x_1" },
    query: { store_id: "store_1" },
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope,
    ...over,
  }) as any
const admin = { type: "admin", id: "user_1" }

beforeEach(() => {
  jest.resetAllMocks()
  storeExists.mockResolvedValue(true)
  listUsers.mockResolvedValue([{ id: "user_1" }])
})

const readers: [
  string,
  (r: any, s: any) => Promise<unknown>,
  keyof typeof svc | null,
][] = [
  ["cycles", cyclesGet as never, "listCycles"],
  ["cycle", cycleGet as never, "getCycle"],
  ["decisions", decisionsGet as never, "listDecisions"],
  ["decision", decisionGet as never, "getDecision"],
  ["learning", learningGet as never, "listLearning"],
  ["objectives", objectivesGet as never, "listObjectives"],
  ["reports", reportsGet as never, "listReports"],
  ["report", reportGet as never, "getReport"],
  ["state", stateGet as never, null],
]

describe.each(readers)("GET %s is store-scoped", (_n, h, key) => {
  it("rejects a missing store, extra keys and malformed ids with 400", async () => {
    for (const query of [
      {},
      { store_id: "bad id" },
      { store_id: "s", extra: "1" },
    ]) {
      const r = res()
      await h(req({ query }), r)
      expect([r.statusCode, r.body.code]).toEqual([400, "invalid_request"])
    }
    expect(storeExists).not.toHaveBeenCalled()
  })

  it("answers 404 store_not_found for an unknown store without reading anything", async () => {
    storeExists.mockResolvedValue(false)
    const r = res()
    await h(req(), r)
    expect([r.statusCode, r.body.code]).toEqual([404, "store_not_found"])
    if (key) expect(svc[key]).not.toHaveBeenCalled()
    expect(readBusinessState).not.toHaveBeenCalled()
  })

  it("maps coded errors (other store's record is 404) and rethrows unknown ones", async () => {
    if (!key) return
    svc[key].mockRejectedValueOnce(new CommerceCeoError("not_found", 404, "no"))
    const r = res()
    await h(req(), r)
    expect([r.statusCode, r.body.code]).toEqual([404, "not_found"])
    svc[key].mockRejectedValueOnce(new Error("db"))
    await expect(h(req(), res())).rejects.toThrow("db")
  })
})

describe("reads pass the store scope and paging", () => {
  it("lists split the paging from the filter", async () => {
    svc.listCycles.mockResolvedValue({ cycles: [] })
    await cyclesGet(
      req({ query: { store_id: "store_1", status: "completed" } }),
      res()
    )
    expect(svc.listCycles).toHaveBeenCalledWith(
      "store_1",
      { status: "completed" },
      { limit: 50, offset: 0 }
    )
    for (const query of [
      { store_id: "s", status: "bogus" },
      { store_id: "s", limit: "101" },
      { store_id: "s", offset: "-1" },
    ]) {
      const bad = res()
      await cyclesGet(req({ query }), bad)
      expect(bad.statusCode).toBe(400)
    }
    svc.listDecisions.mockResolvedValue({})
    await decisionsGet(req({ query: { store_id: "s", agent_id: "a1" } }), res())
    expect(svc.listDecisions.mock.calls[0]).toEqual([
      "s",
      { agent_id: "a1" },
      { limit: 50, offset: 0 },
    ])
    svc.listLearning.mockResolvedValue({})
    await learningGet(req({ query: { store_id: "s" } }), res())
    expect(svc.listLearning.mock.calls[0][0]).toBe("s")
    svc.listReports.mockResolvedValue({})
    await reportsGet(req({ query: { store_id: "s", kind: "daily" } }), res())
    expect(svc.listReports.mock.calls[0][1]).toEqual({ kind: "daily" })
  })

  it("detail reads pass the id and store; objectives default to the active versions", async () => {
    svc.getCycle.mockResolvedValue({ id: "x_1" })
    const r = res()
    await cycleGet(req(), r)
    expect(svc.getCycle).toHaveBeenCalledWith("x_1", "store_1")
    expect(r.body).toEqual({ cycle: { id: "x_1" } })
    svc.listObjectives.mockResolvedValue([])
    await objectivesGet(req(), res())
    expect(svc.listObjectives).toHaveBeenCalledWith("store_1", {
      key: undefined,
      history: false,
    })
    await objectivesGet(
      req({ query: { store_id: "s", history: "true" } }),
      res()
    )
    expect(svc.listObjectives.mock.calls[1][1].history).toBe(true)
  })

  it("state shows the read model; agents shows the code-only catalogue with AI off", async () => {
    readBusinessState.mockResolvedValue({ sources: [] })
    const r = res()
    await stateGet(req(), r)
    expect(readBusinessState).toHaveBeenCalledWith(scope, "store_1")
    expect(r.body).toEqual({ state: { sources: [] } })
    const a = res()
    await agents({} as never, a)
    expect(a.body.ai).toBe("off")
    expect(a.body.agents).toBeDefined()
  })
})

const writers: [
  string,
  (r: any, s: any) => Promise<unknown>,
  Record<string, unknown>,
][] = [
  ["cycle run", cyclesPost as never, {}],
  ["objective", objectivesPost as never, { key: "k", targets: {} }],
  ["report", reportsPost as never, { kind: "daily" }],
  ["proposal decision", learningDecide as never, { decision: "rejected" }],
]

describe.each(writers)(
  "POST %s needs a signed-in admin user (fail closed)",
  (_n, h, body) => {
    it("API keys, malformed actors and deleted users get 403 and nothing runs", async () => {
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
      expect(runOperatingCycle).not.toHaveBeenCalled()
      expect(generateReport).not.toHaveBeenCalled()
      expect(svc.setObjective).not.toHaveBeenCalled()
      expect(svc.decideProposal).not.toHaveBeenCalled()
    })

    it("requires a known store first", async () => {
      storeExists.mockResolvedValue(false)
      const r = res()
      await h(req({ body }), r)
      expect(r.statusCode).toBe(404)
    })
  }
)

describe("operating cycle run", () => {
  it("validates bounds and runs a manual cycle as the admin", async () => {
    for (const body of [
      { max_steps: 0 },
      { max_steps: 1_000_000 },
      { max_runtime_ms: 1 },
      { idempotency_key: "short" },
      { extra: 1 },
    ]) {
      const r = res()
      await cyclesPost(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(runOperatingCycle).not.toHaveBeenCalled()
    runOperatingCycle.mockResolvedValue({ cycle: { id: "c" }, created: true })
    const r = res()
    await cyclesPost(req({ body: { idempotency_key: "abcdefgh1" } }), r)
    expect(r.statusCode).toBe(201)
    expect(runOperatingCycle).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({
        store_id: "store_1",
        kind: "manual",
        idempotency_key: "manual:abcdefgh1",
      }),
      admin
    )
  })

  it("the same key returns the first cycle with 200; a running cycle is a coded 409", async () => {
    runOperatingCycle.mockResolvedValueOnce({
      cycle: { id: "c" },
      created: false,
    })
    const r = res()
    await cyclesPost(req(), r)
    expect(r.statusCode).toBe(200)
    // Without a key each call gets a distinct generated key.
    runOperatingCycle.mockResolvedValue({ cycle: {}, created: true })
    await cyclesPost(req(), res())
    await cyclesPost(req(), res())
    const keys = runOperatingCycle.mock.calls.map((c) => c[1].idempotency_key)
    expect(new Set(keys).size).toBe(3)
    expect(keys.every((k: string) => k.startsWith("manual:"))).toBe(true)
    runOperatingCycle.mockRejectedValueOnce(
      new CommerceCeoError("cycle_running", 409, "running")
    )
    const busy = res()
    await cyclesPost(req(), busy)
    expect([busy.statusCode, busy.body.code]).toEqual([409, "cycle_running"])
  })
})

describe("objectives, reports and proposal decisions", () => {
  it("objective versions are written as the admin and refusals keep their status", async () => {
    svc.setObjective.mockResolvedValue({ id: "o" })
    const body = { key: "k", targets: {} }
    const r = res()
    await objectivesPost(req({ body }), r)
    expect([r.statusCode, r.body]).toEqual([201, { objective: { id: "o" } }])
    expect(svc.setObjective).toHaveBeenCalledWith("store_1", body, admin)
    svc.setObjective.mockRejectedValueOnce(
      new CommerceCeoError("invalid_target", 400, "bad")
    )
    const bad = res()
    await objectivesPost(req({ body }), bad)
    expect(bad.statusCode).toBe(400)
  })

  it("report generation validates kind and date, and uses a fresh key per request", async () => {
    for (const body of [
      {},
      { kind: "yearly" },
      { kind: "daily", at: "yesterday" },
      { kind: "daily", extra: 1 },
    ]) {
      const r = res()
      await reportsPost(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(generateReport).not.toHaveBeenCalled()
    generateReport.mockResolvedValue({ report: { id: "r" } })
    const r = res()
    await reportsPost(
      req({ body: { kind: "weekly", at: "2026-03-10T12:00:00Z" } }),
      r
    )
    expect(r.statusCode).toBe(201)
    const [, input, actor] = generateReport.mock.calls[0]
    expect(actor).toEqual(admin)
    expect(input).toMatchObject({ store_id: "store_1", kind: "weekly" })
    expect(input.idempotency_key).toMatch(/^manual:weekly:/)
    expect(input.period).toBeDefined()
  })

  it("a proposal decision validates the body and records it as the admin", async () => {
    for (const body of [
      {},
      { decision: "maybe" },
      { decision: "accepted", decision_ref: "not a D number" },
      { decision: "accepted", extra: 1 },
    ]) {
      const r = res()
      await learningDecide(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(svc.decideProposal).not.toHaveBeenCalled()
    svc.decideProposal.mockResolvedValue({ id: "l" })
    const r = res()
    await learningDecide(req({ body: { decision: "rejected" } }), r)
    expect(svc.decideProposal).toHaveBeenCalledWith(
      "x_1",
      "store_1",
      { decision: "rejected" },
      admin
    )
    expect(r.body).toEqual({ learning: { id: "l" } })
    svc.decideProposal.mockRejectedValueOnce(
      new CommerceCeoError(
        "decision_ref_required",
        400,
        "owner D-number needed"
      )
    )
    const bad = res()
    await learningDecide(req({ body: { decision: "accepted" } }), bad)
    expect([bad.statusCode, bad.body.code]).toEqual([
      400,
      "decision_ref_required",
    ])
  })
})
