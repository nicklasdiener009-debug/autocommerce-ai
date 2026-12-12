import { ResearchRulesError } from "../../../../../lib/research/rules"
import { ResearchError } from "../../../../../lib/research/run"
import { actorOf, intQuery, sendError } from "../shared"
import { GET as listCandidates } from "../candidates/route"
import { GET as getCandidate } from "../candidates/[id]/route"
import { POST as generate } from "../candidates/generate/route"
import { POST as score } from "../candidates/score/route"
import { POST as addAssumptionRoute } from "../candidates/[id]/assumptions/route"
import { GET as listReports, POST as createReportRoute } from "../reports/route"
import { GET as getReport } from "../reports/[id]/route"

const store = {
  listCandidates: jest.fn(),
  latestScores: jest.fn(),
  listScores: jest.fn(),
  listAssumptions: jest.fn(),
  listReports: jest.fn(),
  getReport: jest.fn(),
}
const run = {
  generateCandidates: jest.fn(),
  scoreCandidates: jest.fn(),
  addAssumption: jest.fn(),
  createReport: jest.fn(),
}
jest.mock("../../../../../lib/research/medusa", () => ({
  containerResearchDeps: () => ({ store, rules: { version: "research-v1" } }),
}))
jest.mock("../../../../../lib/research/run", () => ({
  ...jest.requireActual("../../../../../lib/research/run"),
  generateCandidates: (...a: unknown[]) => run.generateCandidates(...a),
  scoreCandidates: (...a: unknown[]) => run.scoreCandidates(...a),
  addAssumption: (...a: unknown[]) => run.addAssumption(...a),
  createReport: (...a: unknown[]) => run.createReport(...a),
}))
jest.mock("../../../../../lib/research/report", () => ({
  renderReportText: (b: any) => `text:${b.t}`,
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined, headers: {} }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  r.setHeader = (k: string, v: string) => ((r.headers[k] = v), r)
  r.send = (b: unknown) => ((r.body = b), r)
  return r
}
const users = { listUsers: jest.fn() }
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: {},
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: { resolve: (k: string) => (k === "user" ? users : undefined) },
    ...over,
  }) as any
const apiKey = { actor_type: "api-key", actor_id: "apk_1" }
beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
})

describe("shared helpers", () => {
  it("intQuery falls back instead of clamping out-of-range input", () => {
    expect(intQuery("5", 50, 1, 200)).toBe(5)
    expect(intQuery("0", 50, 1, 200)).toBe(50)
    expect(intQuery("201", 50, 1, 200)).toBe(50)
    expect(intQuery("1.5", 50, 1, 200)).toBe(50)
    expect(intQuery(undefined, 50, 0, 100)).toBe(50) // NaN falls back
    expect(intQuery("0", 7, 0, 9)).toBe(0)
  })

  it("actorOf: users are admins, anything else is an agent", () => {
    expect(actorOf(req())).toEqual({ actor_type: "admin", actor_id: "user_1" })
    expect(actorOf(req({ auth_context: apiKey }))).toEqual({
      actor_type: "agent",
      actor_id: "apk_1",
    })
    expect(actorOf(req({ auth_context: undefined }))).toEqual({
      actor_type: "agent",
      actor_id: "unknown",
    })
  })

  it("sendError: coded, rules (no detail leak), lifecycle by name, else rethrow", () => {
    let r = res()
    sendError(r, new ResearchError("nope", "no", 409))
    expect(r.statusCode).toBe(409)
    r = res()
    sendError(r, new ResearchRulesError("secret path /etc/x"))
    expect(r.statusCode).toBe(500)
    expect(JSON.stringify(r.body)).not.toContain("secret")
    const life = (code: unknown, status: unknown) =>
      Object.assign(new Error("x"), { name: "LifecycleError", code, status })
    r = res()
    sendError(r, life("gate_not_met", 409))
    expect(r.body).toEqual({ code: "gate_not_met", message: "gate not met" })
    // a 5xx, a non-snake code or a different name are not exposed
    for (const e of [
      life("gate_not_met", 500),
      life("Bad Code!", 409),
      life("gate_not_met", "409"),
      Object.assign(new Error("x"), {
        name: "Other",
        code: "a_b",
        status: 409,
      }),
    ])
      expect(() => sendError(res(), e)).toThrow()
  })
})

describe("candidates", () => {
  it("list: invalid status 400, filter and paging passed, latest score attached", async () => {
    let r = res()
    await listCandidates(req({ query: { status: "bogus" } }), r)
    expect(r.statusCode).toBe(400)
    expect(store.listCandidates).not.toHaveBeenCalled()
    store.listCandidates.mockResolvedValue([{ id: "c1" }, { id: "c2" }])
    store.latestScores.mockResolvedValue(
      new Map([
        [
          "c1",
          {
            id: "s1",
            scoring_version: "v",
            total: 7,
            confidence: "low",
            disqualifiers: [],
            computed_at: "t",
            secret_field: "x",
          },
        ],
      ])
    )
    r = res()
    await listCandidates(
      req({ query: { status: "evaluated", limit: "500", offset: "-1" } }),
      r
    )
    expect(store.listCandidates).toHaveBeenCalledWith(
      { status: ["evaluated"] },
      { skip: 0, take: 50 }
    )
    expect(r.body.candidates[0].latest_score).toEqual({
      id: "s1",
      scoring_version: "v",
      total: 7,
      confidence: "low",
      disqualifiers: [],
      computed_at: "t",
    })
    expect(r.body.candidates[1].latest_score).toBeNull()
    expect(r.body.label).toMatch(/not a demand forecast/)
  })

  it("detail: 404 for bad or unknown id, assumptions are labelled assumed", async () => {
    let r = res()
    await getCandidate(req({ params: { id: "a-b" } }), r)
    expect(r.statusCode).toBe(404)
    store.listCandidates.mockResolvedValueOnce([])
    r = res()
    await getCandidate(req({ params: { id: "c1" } }), r)
    expect(r.statusCode).toBe(404)
    store.listCandidates.mockResolvedValueOnce([{ id: "c1" }])
    store.listScores.mockResolvedValue([{ id: "s" }])
    store.listAssumptions.mockResolvedValue([
      { key: "k", evidence: "measured" },
    ])
    r = res()
    await getCandidate(req({ params: { id: "c1" } }), r)
    expect(r.body.assumptions).toEqual([{ key: "k", evidence: "assumed" }])
    expect(store.listScores).toHaveBeenCalledWith("c1", 20)
  })

  it("generate: rejects a body, passes the actor", async () => {
    let r = res()
    await generate(req({ body: { x: 1 } }), r)
    expect(r.statusCode).toBe(400)
    run.generateCandidates.mockResolvedValue({ created: 2 })
    r = res()
    await generate(req({ auth_context: apiKey }), r)
    expect(r.body).toEqual({ created: 2 })
    expect(run.generateCandidates.mock.calls[0][1]).toEqual({
      actor_type: "agent",
      actor_id: "apk_1",
    })
  })

  it("score: validates candidate_ids (empty, odd chars, over 500)", async () => {
    for (const body of [
      { candidate_ids: [] },
      { candidate_ids: ["a b"] },
      { candidate_ids: Array.from({ length: 501 }, (_, i) => `c${i}`) },
      { other: 1 },
    ]) {
      const r = res()
      await score(req({ body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(run.scoreCandidates).not.toHaveBeenCalled()
    run.scoreCandidates.mockResolvedValue({ scored: 1 })
    const r = res()
    await score(req({ body: { candidate_ids: ["c1"] } }), r)
    expect(r.body).toMatchObject({ scoring_version: "research-v1", scored: 1 })
    expect(run.scoreCandidates.mock.calls[0][1].candidate_ids).toEqual(["c1"])
  })

  it("assumptions: 403 for API keys comes first; validates key, value, note", async () => {
    const ok = { key: "selling_price_eur_minor", value: "1999" }
    let r = res()
    await addAssumptionRoute(
      req({ auth_context: apiKey, params: { id: "c1" }, body: ok }),
      r
    )
    expect(r.statusCode).toBe(403)
    r = res()
    await addAssumptionRoute(req({ params: { id: "a-b" }, body: ok }), r)
    expect(r.statusCode).toBe(404)
    for (const body of [
      {},
      { ...ok, key: "other" },
      { ...ok, value: "" },
      { ...ok, value: "x".repeat(33) },
      { ...ok, note: "n".repeat(501) },
      { ...ok, extra: 1 },
    ]) {
      r = res()
      await addAssumptionRoute(req({ params: { id: "c1" }, body }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(run.addAssumption).not.toHaveBeenCalled()
    run.addAssumption.mockResolvedValue({ id: "a1" })
    r = res()
    await addAssumptionRoute(
      req({ params: { id: "c1" }, body: { ...ok, note: "n" } }),
      r
    )
    expect(r.statusCode).toBe(201)
    expect(r.body).toEqual({ assumption: { id: "a1", evidence: "assumed" } })
    expect(run.addAssumption.mock.calls[0].slice(1)).toEqual([
      "c1",
      { ...ok, note: "n" },
      "user_1",
    ])
  })
})

describe("writes need an existing user or a secret API key (RS-L1)", () => {
  const writes: [string, any, Record<string, unknown>][] = [
    ["generate", generate, {}],
    ["score", score, {}],
    ["report", createReportRoute, {}],
    [
      "assumption",
      addAssumptionRoute,
      {
        params: { id: "c1" },
        body: { key: "selling_price_eur_minor", value: "1999" },
      },
    ],
  ]
  it.each(writes)(
    "%s: a deleted user's token, an unknown actor type and no auth get 403",
    async (_n, route, over) => {
      users.listUsers.mockResolvedValue([])
      for (const auth_context of [
        undefined,
        { actor_type: "service", actor_id: "x" },
        { actor_type: "user", actor_id: "user_1" },
        { actor_type: "user", actor_id: "a b" },
      ]) {
        const r = res()
        await route(req({ ...over, auth_context }), r)
        expect(r.statusCode).toBe(403)
      }
      expect(run.generateCandidates).not.toHaveBeenCalled()
      expect(run.scoreCandidates).not.toHaveBeenCalled()
      expect(run.createReport).not.toHaveBeenCalled()
      expect(run.addAssumption).not.toHaveBeenCalled()
    }
  )
})

describe("reports", () => {
  it("create: validates ids, 201, errors mapped", async () => {
    let r = res()
    await createReportRoute(req({ body: { candidate_ids: [] } }), r)
    expect(r.statusCode).toBe(400)
    run.createReport.mockResolvedValueOnce({ id: "r1" })
    r = res()
    await createReportRoute(req(), r)
    expect(r.statusCode).toBe(201)
    expect(run.createReport.mock.calls[0][1]).toEqual({
      actor: { actor_type: "admin", actor_id: "user_1" },
    })
    run.createReport.mockRejectedValueOnce(
      new ResearchError("no_scores", "none", 409)
    )
    r = res()
    await createReportRoute(req(), r)
    expect(r.statusCode).toBe(409)
  })

  it("list: strips the stored body and defaults paging", async () => {
    store.listReports.mockResolvedValue([{ id: "r1", body_json: { big: 1 } }])
    const r = res()
    await listReports(req({ query: { limit: "1000" } }), r)
    expect(r.body).toEqual({ reports: [{ id: "r1" }] })
    expect(store.listReports).toHaveBeenCalledWith({ skip: 0, take: 20 })
  })

  it("detail: 404s, format validation, text and json rendering", async () => {
    let r = res()
    await getReport(req({ params: { id: "a-b" } }), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await getReport(req({ params: { id: "r1" }, query: { format: "pdf" } }), r)
    expect(r.statusCode).toBe(400)
    expect(store.getReport).not.toHaveBeenCalled()
    store.getReport.mockResolvedValueOnce(null)
    r = res()
    await getReport(req({ params: { id: "r1" } }), r)
    expect(r.statusCode).toBe(404)
    store.getReport.mockResolvedValue({ id: "r1", body_json: { t: "x" } })
    r = res()
    await getReport(req({ params: { id: "r1" }, query: { format: "text" } }), r)
    expect(r.headers["content-type"]).toBe("text/plain; charset=utf-8")
    expect(r.body).toBe("text:x")
    r = res()
    await getReport(req({ params: { id: "r1" }, query: { format: "json" } }), r)
    expect(r.body.rendered).toBe("text:x")
  })
})
