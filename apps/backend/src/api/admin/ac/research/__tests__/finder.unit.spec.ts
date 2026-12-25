import { GET } from "../finder/route"
import { finderRow } from "../../../../../lib/research/finder"

const store = { listCandidates: jest.fn(), latestScores: jest.fn() }
const lifecycle = { currentState: jest.fn() }
jest.mock("../../../../../lib/research/medusa", () => ({
  containerResearchDeps: () => ({ store, lifecycle }),
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const users = { listUsers: jest.fn() }
const queryApi = { graph: jest.fn() }
const req = (over: Record<string, unknown> = {}) =>
  ({
    query: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: {
      resolve: (k: string) =>
        k === "user" ? users : k === "query" ? queryApi : undefined,
    },
    ...over,
  }) as any

const cand = (id: string, status = "evaluated") => ({
  id,
  link_id: `l_${id}`,
  product_id: `p_${id}`,
  supplier_id: "s1",
  status,
  duplicate_of: null,
  created_from_run_id: null,
  created_at: "2026-12-19T00:00:00Z",
})
const score = (total: number, over: Record<string, unknown> = {}) => ({
  id: "sc",
  candidate_id: "c",
  scoring_version: "research-v1",
  inputs: {
    offers: [
      { variant_id: "v1", cost: { currency: "EUR", amount_minor: "400" } },
      { variant_id: "v2", cost: { currency: "EUR", amount_minor: "900" } },
    ],
    prices: [
      { variant_id: "v1", currency: "EUR", amount_minor: "1000" },
      { variant_id: "v2", currency: "EUR", amount_minor: "2000" },
    ],
  },
  weights: {},
  components: [{ id: "gross_margin", value: 5500, reason: "lowest" }],
  total,
  confidence: "medium",
  missing: [],
  disqualifiers: [],
  reasons: [],
  computed_at: "2026-12-19T01:00:00Z",
  ...over,
})

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
  lifecycle.currentState.mockResolvedValue(4)
})

describe("finderRow", () => {
  it("takes cost, price and margin from the stored score", () => {
    const r = finderRow(cand("a") as any, score(7000) as any, 4)
    expect(r.cost_minor).toEqual({ min: "400", max: "900" })
    expect(r.price_minor).toEqual({ min: "1000", max: "2000" })
    expect(r.margin_bp).toBe(5500)
    expect(r.score?.total).toBe(7000)
  })
  it("leaves unknowns null and ignores non-EUR or malformed amounts", () => {
    const s = score(1, {
      inputs: {
        offers: [
          { variant_id: "v", cost: { currency: "USD", amount_minor: "5" } },
          { variant_id: "w", cost: { currency: "EUR", amount_minor: "-1" } },
        ],
        prices: [],
      },
      components: [{ id: "gross_margin", value: null, reason: "no_price" }],
    })
    const r = finderRow(cand("a") as any, s as any, null)
    expect(r.cost_minor).toBeNull()
    expect(r.price_minor).toBeNull()
    expect(r.margin_bp).toBeNull()
    expect(r.margin_note).toBe("no_price")
    expect(finderRow(cand("b") as any, null, 2).score).toBeNull()
  })
})

describe("GET /admin/ac/research/finder", () => {
  it("refuses an API key and a deleted user", async () => {
    let r = res()
    await GET(
      req({ auth_context: { actor_type: "api-key", actor_id: "k" } }),
      r
    )
    expect(r.statusCode).toBe(403)
    users.listUsers.mockResolvedValue([])
    r = res()
    await GET(req(), r)
    expect(r.statusCode).toBe(403)
    expect(store.listCandidates).not.toHaveBeenCalled()
  })

  it("refuses a request with no auth context", async () => {
    const r = res()
    await GET(req({ auth_context: undefined }), r)
    expect(r.statusCode).toBe(403)
  })

  it("lists rows best score first and excludes archived candidates", async () => {
    store.listCandidates.mockResolvedValue([cand("a"), cand("b"), cand("c")])
    store.latestScores.mockResolvedValue(
      new Map([
        ["a", score(3000)],
        ["b", score(9000)],
      ])
    )
    const r = res()
    await GET(req({ query: { limit: "10" } }), r)
    expect(store.listCandidates).toHaveBeenCalledWith(
      { status: ["candidate", "evaluated", "disqualified"] },
      { skip: 0, take: 10 }
    )
    expect(r.body.rows.map((x: any) => x.candidate_id)).toEqual(["b", "a", "c"])
    expect(r.body.rows[2].score).toBeNull()
  })

  it("adds product titles, and still answers when the lookup fails", async () => {
    store.listCandidates.mockResolvedValue([cand("a")])
    store.latestScores.mockResolvedValue(new Map([["a", score(3000)]]))
    queryApi.graph.mockResolvedValueOnce({
      data: [{ id: "p_a", title: "Mug" }],
    })
    let r = res()
    await GET(req(), r)
    expect(r.body.rows[0].title).toBe("Mug")
    queryApi.graph.mockRejectedValueOnce(new Error("down"))
    r = res()
    await GET(req(), r)
    expect(r.statusCode).toBe(200)
    expect(r.body.rows[0].title).toBeNull()
  })

  it("never writes: only read methods are called", async () => {
    store.listCandidates.mockResolvedValue([])
    store.latestScores.mockResolvedValue(new Map())
    const r = res()
    await GET(req(), r)
    expect(r.statusCode).toBe(200)
    expect(Object.keys(store)).toEqual(["listCandidates", "latestScores"])
  })
})
