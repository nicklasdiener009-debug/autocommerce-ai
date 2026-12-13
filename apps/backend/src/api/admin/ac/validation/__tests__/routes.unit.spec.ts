import { ValidationError } from "../../../../../lib/validation/run/run"
import { ProductValidationError } from "../../../../../modules/product-validation/errors"
import {
  attestationBody,
  paymentFeeBody,
  runBody,
  runsQuery,
  sendError,
  shippingCostBody,
} from "../shared"
import { GET as listRuns, POST as startRun } from "../runs/route"
import { GET as getRun } from "../runs/[id]/route"
import { GET as getLink } from "../links/[link_id]/route"
import { POST as attest } from "../links/[link_id]/attestations/route"
import { POST as linkCost } from "../links/[link_id]/cost-inputs/route"
import { POST as feeCost } from "../cost-inputs/route"

const run = {
  runValidation: jest.fn(),
  readEligibility: jest.fn(),
  addAttestation: jest.fn(),
  addCostInput: jest.fn(),
}
const store = { listRuns: jest.fn(), getRun: jest.fn() }
jest.mock("../../../../../lib/validation/run/medusa", () => ({
  containerValidationDeps: () => ({ store }),
}))
jest.mock("../../../../../lib/validation/run/run", () => ({
  ...jest.requireActual("../../../../../lib/validation/run/run"),
  runValidation: (...a: unknown[]) => run.runValidation(...a),
  readEligibility: (...a: unknown[]) => run.readEligibility(...a),
  addAttestation: (...a: unknown[]) => run.addAttestation(...a),
  addCostInput: (...a: unknown[]) => run.addCostInput(...a),
}))

const users = { listUsers: jest.fn() }
const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { link_id: "link_1", id: "vr_1" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: { resolve: (k: string) => (k === "user" ? users : undefined) },
    ...over,
  }) as any
const apiKey = { actor_type: "api-key", actor_id: "apk_1" }
const hash = "a".repeat(64)

beforeEach(() => {
  jest.resetAllMocks()
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
})

describe("schemas", () => {
  it("cost values are non-negative integers without leading zeros, max 12 digits", () => {
    const ok = { market: "nl", kind: "shipping_cost_minor" }
    for (const value of ["0", "5", "123456789012"])
      expect(shippingCostBody.safeParse({ ...ok, value }).success).toBe(true)
    for (const value of ["", "01", "-1", "1.5", "1234567890123", 5, "1e3"])
      expect(shippingCostBody.safeParse({ ...ok, value }).success).toBe(false)
    expect(
      shippingCostBody.safeParse({ ...ok, market: "fr", value: "1" }).success
    ).toBe(false)
    expect(
      shippingCostBody.safeParse({ ...ok, kind: "payment_fee_bp", value: "1" })
        .success
    ).toBe(false)
    expect(
      paymentFeeBody.safeParse({
        market: "de",
        kind: "payment_fee_bp",
        value: "150",
      }).success
    ).toBe(true)
    expect(
      paymentFeeBody.safeParse({
        market: "de",
        kind: "shipping_cost_minor",
        value: "1",
      }).success
    ).toBe(false)
  })

  it("attestations: confirmed takes only evidence_reviewed, rejected takes its three codes", () => {
    const base = { kind: "safety", catalogue_hash: hash }
    expect(
      attestationBody.safeParse({
        ...base,
        decision: "confirmed",
        reason_code: "evidence_reviewed",
      }).success
    ).toBe(true)
    expect(
      attestationBody.safeParse({
        ...base,
        decision: "confirmed",
        reason_code: "insufficient_evidence",
      }).success
    ).toBe(false)
    expect(
      attestationBody.safeParse({
        ...base,
        decision: "rejected",
        reason_code: "requires_follow_up",
      }).success
    ).toBe(true)
    for (const bad of [
      { ...base, decision: "maybe", reason_code: "evidence_reviewed" },
      {
        ...base,
        kind: "taste",
        decision: "confirmed",
        reason_code: "evidence_reviewed",
      },
      {
        ...base,
        catalogue_hash: "A".repeat(64),
        decision: "confirmed",
        reason_code: "evidence_reviewed",
      },
      {
        ...base,
        catalogue_hash: "a".repeat(63),
        decision: "confirmed",
        reason_code: "evidence_reviewed",
      },
      { ...base, decision: "confirmed", reason_code: "free text", note: "x" },
    ])
      expect(attestationBody.safeParse(bad).success).toBe(false)
  })

  it("run body needs both ids; list query pages are bounded", () => {
    expect(runBody.safeParse({ link_id: "l" }).success).toBe(false)
    expect(
      runBody.safeParse({ link_id: "l", store_id: "s", force: true }).success
    ).toBe(false)
    expect(runsQuery.parse({})).toMatchObject({ limit: 50, offset: 0 })
    for (const q of [{ limit: "0" }, { limit: "101" }, { status: "great" }])
      expect(runsQuery.safeParse(q).success).toBe(false)
  })

  it("sendError: the three coded error classes, others rethrown", () => {
    for (const e of [
      new ValidationError("a", 409, "m"),
      new ProductValidationError("a", 409, "m"),
    ]) {
      const r = res()
      sendError(r, e)
      expect(r.statusCode).toBe(409)
    }
    expect(() => sendError(res(), new Error("x"))).toThrow()
  })
})

describe("POST runs", () => {
  const body = { link_id: "link_1", store_id: "store_1" }
  it("validates the body before any auth lookup", async () => {
    const r = res()
    await startRun(req({ body: {}, auth_context: apiKey }), r)
    expect(r.statusCode).toBe(400)
    expect(run.runValidation).not.toHaveBeenCalled()
  })

  it("an API key may start a run, as an agent", async () => {
    run.runValidation.mockResolvedValue({ run: { id: "vr_1" } })
    const r = res()
    await startRun(req({ body, auth_context: apiKey }), r)
    expect(r.statusCode).toBe(201)
    expect(run.runValidation.mock.calls[0].slice(1)).toEqual([
      "link_1",
      { actor_type: "agent", actor_id: "apk_1" },
      "store_1",
    ])
  })

  it("a token of a deleted user may not start a run", async () => {
    users.listUsers.mockResolvedValue([])
    const r = res()
    await startRun(req({ body }), r)
    expect(r.statusCode).toBe(403)
    expect(run.runValidation).not.toHaveBeenCalled()
  })

  it("an existing admin user runs as admin; gate refusals keep their status", async () => {
    run.runValidation.mockResolvedValueOnce({ run: {} })
    await startRun(req({ body }), res())
    expect(run.runValidation.mock.calls[0][2]).toEqual({
      actor_type: "admin",
      actor_id: "user_1",
    })
    run.runValidation.mockRejectedValueOnce(
      new ValidationError("store_not_ready", 409, "setup")
    )
    const r = res()
    await startRun(req({ body }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe("store_not_ready")
    run.runValidation.mockRejectedValueOnce(
      new ValidationError("validation_busy", 423, "busy")
    )
    const r2 = res()
    await startRun(req({ body }), r2)
    expect(r2.statusCode).toBe(423)
  })
})

describe("GET runs", () => {
  it("lists with filter, defaults and echoes paging; rejects bad queries", async () => {
    store.listRuns.mockResolvedValue({ runs: [], count: 0 })
    let r = res()
    await listRuns(
      req({ query: { link_id: "link_1", status: "passed", limit: "5" } }),
      r
    )
    expect(store.listRuns).toHaveBeenCalledWith(
      { link_id: "link_1", status: "passed" },
      { limit: 5, offset: 0 }
    )
    expect(r.body).toMatchObject({ limit: 5, offset: 0 })
    for (const query of [{ stray: 1 }, { link_id: "a b" }, { offset: "-1" }]) {
      r = res()
      await listRuns(req({ query }), r)
      expect(r.statusCode).toBe(400)
    }
  })

  it("get by id: 404 for a bad id; the store's error mapped", async () => {
    const scoped = (over: Record<string, unknown> = {}) =>
      req({ query: { store_id: "sc_a" }, ...over })
    let r = res()
    await getRun(scoped({ params: { id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
    store.getRun.mockResolvedValueOnce({ id: "vr_1", store_id: "sc_a" })
    r = res()
    await getRun(scoped(), r)
    expect(r.body).toEqual({ run: { id: "vr_1", store_id: "sc_a" } })
    store.getRun.mockRejectedValueOnce(
      new ProductValidationError("run_not_found", 404, "no")
    )
    r = res()
    await getRun(scoped(), r)
    expect([r.statusCode, r.body]).toEqual([
      404,
      { code: "not_found", message: "validation run not found" },
    ])
  })

  it("get by id needs the store scope; another store's run is 404 (B122-04)", async () => {
    let r = res()
    await getRun(req(), r)
    expect([r.statusCode, r.body.code]).toEqual([400, "store_required"])
    for (const query of [{ store_id: "a b" }, { store_id: "sc_a", x: "1" }]) {
      r = res()
      await getRun(req({ query }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(store.getRun).not.toHaveBeenCalled()
    for (const store_id of ["sc_b", null]) {
      store.getRun.mockResolvedValueOnce({ id: "vr_1", store_id, results: [] })
      r = res()
      await getRun(req({ query: { store_id: "sc_a" } }), r)
      expect([r.statusCode, r.body]).toEqual([
        404,
        { code: "not_found", message: "validation run not found" },
      ])
    }
  })

  it("get by id under a store scope: another store's or a storeless run is 404 (B134-01)", async () => {
    store.getRun.mockResolvedValue({ id: "vr_1", store_id: "store_a" })
    let r = res()
    await getRun(req({ query: { store_id: "store_a" } }), r)
    expect(r.body).toEqual({ run: { id: "vr_1", store_id: "store_a" } })
    r = res()
    await getRun(req({ query: { store_id: "store_b" } }), r)
    expect([r.statusCode, r.body]).toEqual([
      404,
      { code: "not_found", message: "validation run not found" },
    ])
    store.getRun.mockResolvedValue({ id: "vr_2", store_id: null })
    r = res()
    await getRun(req({ query: { store_id: "store_b" } }), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await getRun(req({ query: { store_id: "a b" } }), r)
    expect(r.statusCode).toBe(400)
    r = res()
    await getRun(req({ query: { other: "x" } }), r)
    expect(r.statusCode).toBe(400)
    store.getRun.mockReset()
  })
})

describe("GET link eligibility", () => {
  it("passes null without a store (nothing eligible), the store id otherwise", async () => {
    run.readEligibility.mockResolvedValue({ eligible: false })
    await getLink(req(), res())
    expect(run.readEligibility.mock.calls[0].slice(1)).toEqual(["link_1", null])
    await getLink(req({ query: { store_id: "store_1" } }), res())
    expect(run.readEligibility.mock.calls[1].slice(1)).toEqual([
      "link_1",
      "store_1",
    ])
    let r = res()
    await getLink(req({ params: { link_id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await getLink(req({ query: { store_id: "a b" } }), r)
    expect(r.statusCode).toBe(400)
  })
})

describe("statements of a person: attestations and costs", () => {
  const att = {
    kind: "legal",
    decision: "confirmed",
    reason_code: "evidence_reviewed",
    catalogue_hash: hash,
  }
  const cases: [string, any, Record<string, unknown>, jest.Mock][] = [
    ["attestation", attest, att, run.addAttestation],
    [
      "link shipping cost",
      linkCost,
      { market: "nl", kind: "shipping_cost_minor", value: "495" },
      run.addCostInput,
    ],
    [
      "market payment fee",
      feeCost,
      { market: "nl", kind: "payment_fee_bp", value: "150" },
      run.addCostInput,
    ],
  ]
  it.each(cases)(
    "%s: API key and deleted user get 403 and nothing is stored",
    async (_n, route, body, fn) => {
      let r = res()
      await route(req({ body, auth_context: apiKey }), r)
      expect(r.statusCode).toBe(403)
      users.listUsers.mockResolvedValue([])
      r = res()
      await route(req({ body }), r)
      expect(r.statusCode).toBe(403)
      expect(fn).not.toHaveBeenCalled()
    }
  )

  it("link routes: bad link id 404; strict body 400", async () => {
    for (const [route, body] of [
      [attest, att],
      [linkCost, cases[1][2]],
    ] as const) {
      let r = res()
      await route(req({ params: { link_id: "a b" }, body }), r)
      expect(r.statusCode).toBe(404)
      r = res()
      await route(req({ body: { ...body, extra: 1 } }), r)
      expect(r.statusCode).toBe(400)
    }
    expect(run.addAttestation).not.toHaveBeenCalled()
    expect(run.addCostInput).not.toHaveBeenCalled()
  })

  it("records the verified user id and the link from the path, never from the body", async () => {
    run.addAttestation.mockResolvedValue({ id: "att_1" })
    let r = res()
    await attest(req({ body: att }), r)
    expect(r.statusCode).toBe(201)
    expect(r.body).toEqual({ attestation: { id: "att_1" } })
    expect(run.addAttestation.mock.calls[0].slice(1)).toEqual([
      { ...att, link_id: "link_1" },
      "user_1",
    ])
    run.addCostInput.mockResolvedValue({ id: "ci_1" })
    r = res()
    await linkCost(req({ body: cases[1][2] }), r)
    expect(run.addCostInput.mock.calls[0].slice(1)).toEqual([
      { ...cases[1][2], link_id: "link_1" },
      "user_1",
    ])
    r = res()
    await linkCost(
      req({ body: { ...(cases[1][2] as object), link_id: "other" } }),
      r
    )
    expect(r.statusCode).toBe(400)
  })

  it("the market-wide fee has link_id null; a changed catalogue is a 409", async () => {
    run.addCostInput.mockResolvedValue({ id: "ci_2" })
    const r = res()
    await feeCost(req({ body: cases[2][2] }), r)
    expect(r.statusCode).toBe(201)
    expect(run.addCostInput.mock.calls[0][1]).toEqual({
      ...(cases[2][2] as object),
      link_id: null,
    })
    run.addAttestation.mockRejectedValueOnce(
      new ValidationError("catalogue_changed", 409, "changed")
    )
    const r2 = res()
    await attest(req({ body: att }), r2)
    expect(r2.statusCode).toBe(409)
    expect(r2.body.code).toBe("catalogue_changed")
  })
})
