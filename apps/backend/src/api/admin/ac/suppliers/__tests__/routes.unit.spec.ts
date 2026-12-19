import { MedusaError } from "@medusajs/framework/utils"
import {
  PipelineNotWiredError,
  RegistryInputError,
  SyncRequestError,
} from "../../../../../lib/supplier/orchestrator/ports"
import {
  intQuery,
  requireUser,
  sendError,
  syncErrorStatus,
  syncBody,
  validSupplierId,
  publicSupplier,
} from "../shared"
import { GET as list, POST as register } from "../route"
import { GET as getSupplier, POST as editSupplier } from "../[id]/route"
import { POST as setStatus } from "../[id]/status/route"
import { POST as validate } from "../[id]/validate/route"
import { GET as metrics } from "../[id]/metrics/route"
import { GET as runs } from "../[id]/runs/route"
import { POST as sync } from "../[id]/sync/route"
import { GET as quality } from "../quality/route"
import { GET as researchExportRoute } from "../research-export/route"
import { GET as alerts } from "../price-alerts/route"
import { POST as decideAlert } from "../price-alerts/[id]/route"
import { GET as candidates } from "../match-candidates/route"
import { POST as decideCandidate } from "../match-candidates/[id]/route"
import { GET as product } from "../products/[link_id]/route"
import { GET as runReport } from "../runs/[run_id]/route"

const registry = {
  listSuppliers: jest.fn(),
  getSupplier: jest.fn(),
  createSupplier: jest.fn(),
  updateSupplier: jest.fn(),
  setStatus: jest.fn(),
  secretStatus: jest.fn(),
}
const offers = { listPriceAlerts: jest.fn(), acknowledgePriceAlert: jest.fn() }
const links = {
  listMatchCandidates: jest.fn(),
  decideMatchCandidate: jest.fn(),
  getLink: jest.fn(),
}
const store = {
  listQualityScores: jest.fn(),
  listRuns: jest.fn(),
  getRun: jest.fn(),
}
const logger = { warn: jest.fn() }
const appLogger = { info: jest.fn() }
const users = { listUsers: jest.fn() }
const d = { ports: { registry, offers, links }, store, logger }
const executeRun = jest.fn()
const validateSupplierConnection = jest.fn()
const supplierMetrics = jest.fn()
const researchExport = jest.fn()
const checkAfterCostAlert = jest.fn()
jest.mock("../../../../../lib/supplier/orchestrator/run", () => ({
  ...jest.requireActual("../../../../../lib/supplier/orchestrator/run"),
  containerDeps: () => d,
  executeRun: (...a: unknown[]) => executeRun(...a),
  validateSupplierConnection: (...a: unknown[]) =>
    validateSupplierConnection(...a),
}))
jest.mock("../../../../../lib/supplier/orchestrator/metrics", () => ({
  supplierMetrics: (...a: unknown[]) => supplierMetrics(...a),
}))
jest.mock("../../../../../lib/supplier/quality/export", () => ({
  researchExport: (...a: unknown[]) => researchExport(...a),
}))
jest.mock("../../../../../lib/validation/expiry/medusa", () => ({
  checkAfterCostAlert: (...a: unknown[]) => checkAfterCostAlert(...a),
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}
const req = (over: Record<string, unknown> = {}) =>
  ({
    params: { id: "acme-feed" },
    query: {},
    body: {},
    auth_context: { actor_type: "user", actor_id: "user_1" },
    scope: {
      resolve: (k: string) =>
        k === "user" ? users : k === "logger" ? appLogger : undefined,
    },
    ...over,
  }) as any
const apiKey = { actor_type: "api-key", actor_id: "apk_1" }

beforeEach(() => {
  jest.resetAllMocks()
  registry.secretStatus.mockResolvedValue({ api_key_ref: { set: true } })
  users.listUsers.mockResolvedValue([{ id: "user_1" }])
})

describe("helpers", () => {
  it("validSupplierId follows the contract regex", () => {
    expect(validSupplierId("acme-feed")).toBe(true)
    for (const v of [
      "a",
      "Acme",
      "a--b",
      "-a",
      "a-",
      "x".repeat(37),
      5,
      undefined,
      "a b",
      "../x",
    ])
      expect(validSupplierId(v)).toBe(false)
  })

  it("intQuery falls back to the default outside the bounds", () => {
    expect(intQuery("3", 20, 1, 100)).toBe(3)
    for (const v of ["0", "101", "x", "1.5", undefined, ""])
      expect(intQuery(v, 20, 1, 100)).toBe(20)
  })

  it("requireUser: API key, anonymous, malformed id and a deleted user are 403", async () => {
    for (const auth_context of [
      apiKey,
      undefined,
      { actor_type: "user" },
      { actor_type: "user", actor_id: "a b" },
    ]) {
      const r = res()
      expect(await requireUser(req({ auth_context }), r)).toBeUndefined()
      expect(r.statusCode).toBe(403)
    }
    users.listUsers.mockResolvedValue([])
    const r = res()
    expect(await requireUser(req(), r)).toBeUndefined()
    expect(r.statusCode).toBe(403)
    users.listUsers.mockResolvedValue([{ id: "user_1" }])
    expect(await requireUser(req(), res())).toBe("user_1")
  })

  it("syncErrorStatus: not_found 404, invalid_ 400, else 409", () => {
    expect(syncErrorStatus("supplier_not_found")).toBe(404)
    expect(syncErrorStatus("invalid_kind")).toBe(400)
    expect(syncErrorStatus("sync_in_progress")).toBe(409)
  })

  it("publicSupplier adds only secret status flags", async () => {
    expect(await publicSupplier(registry as any, { id: "x" } as any)).toEqual({
      id: "x",
      secrets: { api_key_ref: { set: true } },
      warnings: ["return_address_missing"],
    })
    expect(
      (
        await publicSupplier(registry as any, {
          id: "x",
          status: "active",
          return_info: { name: "n" },
        } as any)
      ).warnings
    ).toEqual([])
  })
})

describe("sendError", () => {
  const run = (e: unknown) => {
    const r = res()
    sendError(r, e)
    return r
  }
  it("maps each known error family", () => {
    expect(
      run(new SyncRequestError("sync_in_progress", "busy", 409)).statusCode
    ).toBe(409)
    expect(run(new PipelineNotWiredError("x")).statusCode).toBe(503)
    expect(run(new RegistryInputError("bad")).statusCode).toBe(400)
    expect(
      run(new MedusaError(MedusaError.Types.INVALID_DATA, "bad data"))
        .statusCode
    ).toBe(400)
    const nf = run(
      new MedusaError(MedusaError.Types.NOT_FOUND, "row 77 secret")
    )
    expect(nf.statusCode).toBe(404)
    expect(JSON.stringify(nf.body)).not.toContain("secret")
    expect(
      run(new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "dup")).statusCode
    ).toBe(409)
  })

  it("truncates invalid-data messages to 300 characters", () => {
    expect(
      run(new RegistryInputError("x".repeat(500))).body.message.length
    ).toBe(300)
  })

  it("SyncError by name gets a status from its code; ConnectorError is 502 and never echoes the upstream status", () => {
    const sync = Object.assign(new Error("x"), {
      name: "SyncError",
      code: "supplier_not_found",
      status: 200,
    })
    expect(run(sync).statusCode).toBe(404)
    const conn = run(
      Object.assign(new Error("401 from supplier"), {
        name: "ConnectorError",
        code: "auth_failed",
        status: 401,
      })
    )
    expect(conn.statusCode).toBe(502)
    expect(conn.body).toEqual({
      code: "supplier_upstream_error",
      message: "auth_failed",
    })
    const noCode = run(
      Object.assign(new Error("secret"), { name: "ConnectorError" })
    )
    expect(noCode.body.message).toBe("supplier request failed")
  })

  it("an error that only carries a status is not trusted; unknown errors rethrow", () => {
    expect(() =>
      sendError(
        res(),
        Object.assign(new Error("x"), {
          name: "Other",
          code: "a_b",
          status: 418,
        })
      )
    ).toThrow()
    expect(() =>
      sendError(
        res(),
        Object.assign(new Error("x"), { name: "SyncError", code: "Bad Code" })
      )
    ).toThrow()
    expect(() => sendError(res(), new Error("boom"))).toThrow("boom")
  })
})

describe("registry routes", () => {
  it("list filters by a known status only and never leaks secret values", async () => {
    registry.listSuppliers.mockResolvedValue([{ id: "a" }])
    let r = res()
    await list(req({ query: { status: "active" } }), r)
    expect(registry.listSuppliers).toHaveBeenLastCalledWith({
      status: ["active"],
    })
    expect(r.body).toEqual({
      suppliers: [
        {
          id: "a",
          secrets: { api_key_ref: { set: true } },
          warnings: ["return_address_missing"],
        },
      ],
    })
    await list(req({ query: { status: "bogus" } }), res())
    expect(registry.listSuppliers).toHaveBeenLastCalledWith(undefined)
    await list(req({ query: { status: ["active", "paused"] } }), res())
    expect(registry.listSuppliers).toHaveBeenLastCalledWith(undefined)
  })

  it("register: 201, registry input errors are 400, duplicates 409", async () => {
    registry.createSupplier.mockResolvedValueOnce({ id: "a" })
    let r = res()
    await register(req({ body: { id: "a" } }), r)
    expect(r.statusCode).toBe(201)
    registry.createSupplier.mockRejectedValueOnce(
      new RegistryInputError("api_key: use api_key_ref")
    )
    r = res()
    await register(req({ body: { api_key: "plaintext" } }), r)
    expect(r.statusCode).toBe(400)
    registry.createSupplier.mockRejectedValueOnce(
      new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "x")
    )
    r = res()
    await register(req({ body: { id: "a" } }), r)
    expect(r.statusCode).toBe(409)
    r = res()
    await register(req({ body: "not an object" }), r)
    expect(r.statusCode).toBe(400)
    r = res()
    await register(req({ body: ["a"] }), r)
    expect(r.statusCode).toBe(400)
  })

  it("get and edit: bad id 404, unknown 404, edit never reaches update for a missing supplier", async () => {
    let r = res()
    await getSupplier(req({ params: { id: "BAD" } }), r)
    expect(r.statusCode).toBe(404)
    registry.getSupplier.mockResolvedValueOnce(undefined)
    r = res()
    await getSupplier(req(), r)
    expect(r.statusCode).toBe(404)
    registry.getSupplier.mockResolvedValueOnce(undefined)
    r = res()
    await editSupplier(req({ body: { name: "n" } }), r)
    expect(r.statusCode).toBe(404)
    expect(registry.updateSupplier).not.toHaveBeenCalled()
    registry.getSupplier.mockResolvedValueOnce({ id: "acme-feed" })
    registry.updateSupplier.mockResolvedValueOnce({
      id: "acme-feed",
      name: "n",
    })
    r = res()
    await editSupplier(req({ body: { name: "n" } }), r)
    expect(registry.updateSupplier).toHaveBeenCalledWith("acme-feed", {
      name: "n",
    })
    expect(r.body.supplier.id).toBe("acme-feed")
  })

  it("status: an API key or a deleted user gets 403 and nothing changes", async () => {
    let r = res()
    await setStatus(
      req({ auth_context: apiKey, body: { status: "paused" } }),
      r
    )
    expect(r.statusCode).toBe(403)
    users.listUsers.mockResolvedValue([])
    r = res()
    await setStatus(req({ body: { status: "paused" } }), r)
    expect(r.statusCode).toBe(403)
    expect(registry.getSupplier).not.toHaveBeenCalled()
    expect(registry.setStatus).not.toHaveBeenCalled()
  })

  it("status: only active, paused and disabled (failing/configured are not settable)", async () => {
    for (const status of ["failing", "configured", "gone", undefined]) {
      const r = res()
      await setStatus(req({ body: { status } }), r)
      expect(r.statusCode).toBe(400)
    }
    let r = res()
    await setStatus(
      req({ params: { id: "BAD" }, body: { status: "paused" } }),
      r
    )
    expect(r.statusCode).toBe(404)
    registry.getSupplier.mockResolvedValueOnce(undefined)
    r = res()
    await setStatus(req({ body: { status: "paused" } }), r)
    expect(r.statusCode).toBe(404)
    registry.getSupplier.mockResolvedValue({ id: "acme-feed" })
    registry.setStatus.mockResolvedValue({ id: "acme-feed", status: "paused" })
    r = res()
    await setStatus(req({ body: { status: "paused" } }), r)
    expect(registry.setStatus).toHaveBeenCalledWith("acme-feed", "paused")
    expect(r.body.supplier.status).toBe("paused")
    expect(appLogger.info).toHaveBeenCalledWith(
      expect.stringContaining("supplier=acme-feed status=paused actor=user_1")
    )
  })

  it("validate and metrics: id check, unknown supplier, window bounds", async () => {
    validateSupplierConnection.mockResolvedValue({ ok: true })
    let r = res()
    await validate(req({ params: { id: "BAD" } }), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await validate(req(), r)
    expect(r.body.check).toEqual({ ok: true })
    expect(r.body.warnings).toEqual(["return_address_missing"].slice(0, 0))
    registry.getSupplier.mockResolvedValueOnce({ id: "acme-feed", status: "active", return_info: null })
    r = res()
    await validate(req(), r)
    expect(r.body.warnings).toEqual(["return_address_missing"])
    registry.getSupplier.mockResolvedValueOnce({ id: "acme-feed", status: "disabled", return_info: null })
    r = res()
    await validate(req(), r)
    expect(r.body.warnings).toEqual([])
    validateSupplierConnection.mockRejectedValueOnce(
      new PipelineNotWiredError("connector")
    )
    r = res()
    await validate(req(), r)
    expect(r.statusCode).toBe(503)
    registry.getSupplier.mockResolvedValueOnce(undefined)
    r = res()
    await metrics(req(), r)
    expect(r.statusCode).toBe(404)
    registry.getSupplier.mockResolvedValue({ id: "acme-feed" })
    supplierMetrics.mockResolvedValue({ m: 1 })
    for (const [q, expected] of [
      [undefined, 30],
      ["7", 7],
      ["400", 30],
      ["0", 30],
    ] as const) {
      await metrics(req({ query: { window_days: q } }), res())
      expect(
        supplierMetrics.mock.calls[supplierMetrics.mock.calls.length - 1][2]
      ).toBe(expected)
    }
  })

  it("runs: replaces the quarantine rows by their count", async () => {
    store.listRuns.mockResolvedValue([{ id: "ssrun_1", quarantine: [{}, {}] }])
    const r = res()
    await runs(req({ query: { limit: "5" } }), r)
    expect(store.listRuns).toHaveBeenCalledWith({ supplier_id: "acme-feed" }, 5)
    expect(r.body).toEqual({ runs: [{ id: "ssrun_1", quarantine_stored: 2 }] })
    const r2 = res()
    await runs(req({ params: { id: "BAD" } }), r2)
    expect(r2.statusCode).toBe(404)
  })
})

describe("sync", () => {
  const started = {
    id: "ssrun_1",
    supplier_id: "acme-feed",
    domain: "catalogue",
    kind: "full_import",
    started_at: "t",
    secret: "x",
  }

  it("schema: kinds, domain, content size and strictness", () => {
    expect(syncBody.safeParse({ kind: "incremental" }).success).toBe(true)
    for (const b of [
      {},
      { kind: "nope" },
      { kind: "incremental", domain: "x" },
      { kind: "incremental", content: "" },
      { kind: "incremental", extra: 1 },
      { kind: "incremental", confirm_updates: "yes" },
    ])
      expect(syncBody.safeParse(b).success).toBe(false)
  })

  it("rejects before starting a run: bad id, bad body", async () => {
    let r = res()
    await sync(req({ params: { id: "BAD" }, body: { kind: "incremental" } }), r)
    expect(r.statusCode).toBe(404)
    r = res()
    await sync(req({ body: { kind: "other" } }), r)
    expect(r.statusCode).toBe(400)
    expect(executeRun).not.toHaveBeenCalled()
  })

  it("202 as soon as the run is recorded, with a whitelist of run fields and the report link", async () => {
    let finish!: () => void
    executeRun.mockImplementation((_d: unknown, _r: unknown, hooks: any) => {
      hooks.onStarted(started)
      return new Promise<void>((resolve) => (finish = resolve))
    })
    const r = res()
    await sync(
      req({
        body: {
          kind: "full_import",
          domain: "catalogue",
          content: "a,b",
          confirm_updates: true,
        },
      }),
      r
    )
    expect(r.statusCode).toBe(202)
    expect(r.body).toEqual({
      run: {
        id: "ssrun_1",
        supplier_id: "acme-feed",
        domain: "catalogue",
        kind: "full_import",
        status: "running",
        started_at: "t",
      },
      report: "/admin/ac/suppliers/runs/ssrun_1",
    })
    expect(executeRun.mock.calls[0][1]).toEqual({
      supplier_id: "acme-feed",
      kind: "full_import",
      domain: "catalogue",
      trigger: "manual",
      upload: "a,b",
      confirm_updates: true,
    })
    finish()
  })

  it("a run that cannot start answers its own error (409 while locked), nothing at 202", async () => {
    executeRun.mockRejectedValue(
      new SyncRequestError("sync_in_progress", "busy", 409)
    )
    const r = res()
    await sync(req({ body: { kind: "incremental" } }), r)
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe("sync_in_progress")
  })

  it("a background failure after the 202 is logged with its code, not thrown or answered", async () => {
    let fail!: (e: unknown) => void
    executeRun.mockImplementation((_d: unknown, _r: unknown, hooks: any) => {
      hooks.onStarted(started)
      return new Promise((_res, rej) => (fail = rej))
    })
    const r = res()
    await sync(req({ body: { kind: "incremental" } }), r)
    expect(r.statusCode).toBe(202)
    fail(new PipelineNotWiredError("x"))
    await new Promise((x) => setImmediate(x))
    expect(logger.warn).toHaveBeenCalledWith(
      "supplier_sync.background_run_failed",
      {
        supplier_id: "acme-feed",
        code: "pipeline_not_wired",
      }
    )
    expect(r.statusCode).toBe(202)
  })
})

describe("read-only lists", () => {
  it("quality: validates supplier_id, clamps score and paging to defaults", async () => {
    let r = res()
    await quality(req({ query: { supplier_id: "BAD" } }), r)
    expect(r.statusCode).toBe(400)
    store.listQualityScores.mockResolvedValue([{ s: 1 }])
    r = res()
    await quality(
      req({
        query: {
          supplier_id: "acme-feed",
          max_score: "40",
          limit: "999",
          offset: "-1",
        },
      }),
      r
    )
    expect(store.listQualityScores).toHaveBeenCalledWith({
      supplier_id: "acme-feed",
      max_score: 40,
      take: 50,
      skip: 0,
    })
    await quality(req({ query: { max_score: "500" } }), res())
    expect(
      store.listQualityScores.mock.calls[
        store.listQualityScores.mock.calls.length - 1
      ][0].max_score
    ).toBe(100)
    await quality(req(), res())
    expect(
      store.listQualityScores.mock.calls[
        store.listQualityScores.mock.calls.length - 1
      ][0].max_score
    ).toBeUndefined()
  })

  it("research export: validates supplier_id and passes a capped limit", async () => {
    let r = res()
    await researchExportRoute(req({ query: { supplier_id: "BAD" } }), r)
    expect(r.statusCode).toBe(400)
    researchExport.mockResolvedValue({ rows: [] })
    r = res()
    await researchExportRoute(req({ query: { limit: "9999" } }), r)
    expect(researchExport.mock.calls[0][1]).toEqual({
      supplier_id: undefined,
      limit: 5000,
    })
    expect(r.body).toEqual({ rows: [] })
  })

  it("price alerts and match candidates validate their filters", async () => {
    for (const query of [{ status: "closed" }, { supplier_id: "BAD" }]) {
      const r = res()
      await alerts(req({ query }), r)
      expect(r.statusCode).toBe(400)
    }
    offers.listPriceAlerts.mockResolvedValue([])
    await alerts(req({ query: { status: "open", limit: "10" } }), res())
    expect(offers.listPriceAlerts).toHaveBeenCalledWith({
      status: "open",
      supplier_id: undefined,
      take: 10,
    })
    let r = res()
    await candidates(req({ query: { status: "merged" } }), r)
    expect(r.statusCode).toBe(400)
    links.listMatchCandidates.mockResolvedValue([])
    await candidates(req({ query: { status: "proposed" } }), res())
    expect(links.listMatchCandidates).toHaveBeenCalledWith({
      status: "proposed",
      take: 50,
    })
  })

  it("product link and run report: id formats, 404s", async () => {
    let r = res()
    await product(req({ params: { link_id: "a b" } }), r)
    expect(r.statusCode).toBe(404)
    links.getLink.mockResolvedValueOnce(undefined)
    r = res()
    await product(req({ params: { link_id: "l_1" } }), r)
    expect(r.statusCode).toBe(404)
    links.getLink.mockResolvedValue({ id: "l_1" })
    store.listQualityScores.mockResolvedValueOnce([])
    r = res()
    await product(req({ params: { link_id: "l_1" } }), r)
    expect(r.body).toEqual({ link: { id: "l_1" }, quality: null })
    for (const run_id of [
      "run_1",
      "ssrun_",
      "ssrun_a-b",
      "ssrun_" + "a".repeat(41),
      undefined,
    ]) {
      r = res()
      await runReport(req({ params: { run_id } }), r)
      expect(r.statusCode).toBe(404)
    }
    expect(store.getRun).not.toHaveBeenCalled()
    store.getRun.mockResolvedValueOnce(undefined)
    r = res()
    await runReport(req({ params: { run_id: "ssrun_abc" } }), r)
    expect(r.statusCode).toBe(404)
    store.getRun.mockResolvedValueOnce({ id: "ssrun_abc" })
    r = res()
    await runReport(req({ params: { run_id: "ssrun_abc" } }), r)
    expect(r.body).toEqual({ run: { id: "ssrun_abc" } })
  })
})

describe("operator decisions", () => {
  it("price alert: 403 for API key before anything is read; accept triggers the validation re-check", async () => {
    let r = res()
    await decideAlert(
      req({
        params: { id: "alert_1" },
        auth_context: apiKey,
        body: { decision: "accept" },
      }),
      r
    )
    expect(r.statusCode).toBe(403)
    expect(offers.acknowledgePriceAlert).not.toHaveBeenCalled()
    r = res()
    await decideAlert(
      req({ params: { id: "a b" }, body: { decision: "accept" } }),
      r
    )
    expect(r.statusCode).toBe(404)
    r = res()
    await decideAlert(
      req({ params: { id: "alert_1" }, body: { decision: "maybe" } }),
      r
    )
    expect(r.statusCode).toBe(400)
    offers.acknowledgePriceAlert.mockResolvedValueOnce({ id: "alert_1" })
    r = res()
    await decideAlert(
      req({ params: { id: "alert_1" }, body: { decision: "accept" } }),
      r
    )
    expect(offers.acknowledgePriceAlert).toHaveBeenCalledWith(
      "alert_1",
      "accept",
      "user_1"
    )
    expect(checkAfterCostAlert).toHaveBeenCalledTimes(1)
    offers.acknowledgePriceAlert.mockResolvedValueOnce({ id: "alert_1" })
    await decideAlert(
      req({ params: { id: "alert_1" }, body: { decision: "reject" } }),
      res()
    )
    expect(checkAfterCostAlert).toHaveBeenCalledTimes(1) // a reject changes no cost
    offers.acknowledgePriceAlert.mockResolvedValueOnce(undefined)
    r = res()
    await decideAlert(
      req({ params: { id: "alert_2" }, body: { decision: "accept" } }),
      r
    )
    expect(r.statusCode).toBe(404)
    expect(checkAfterCostAlert).toHaveBeenCalledTimes(1)
  })

  it("a deleted user's token cannot decide alerts or candidates", async () => {
    users.listUsers.mockResolvedValue([])
    let r = res()
    await decideAlert(
      req({ params: { id: "alert_1" }, body: { decision: "accept" } }),
      r
    )
    expect(r.statusCode).toBe(403)
    r = res()
    await decideCandidate(
      req({ params: { id: "mc_1" }, body: { decision: "ignored" } }),
      r
    )
    expect(r.statusCode).toBe(403)
    expect(offers.acknowledgePriceAlert).not.toHaveBeenCalled()
    expect(links.decideMatchCandidate).not.toHaveBeenCalled()
  })

  it("match candidate: user only, three decisions, unknown is 404", async () => {
    let r = res()
    await decideCandidate(
      req({
        params: { id: "mc_1" },
        auth_context: apiKey,
        body: { decision: "ignored" },
      }),
      r
    )
    expect(r.statusCode).toBe(403)
    r = res()
    await decideCandidate(
      req({ params: { id: "mc_1" }, body: { decision: "merge" } }),
      r
    )
    expect(r.statusCode).toBe(400)
    links.decideMatchCandidate.mockResolvedValueOnce({ id: "mc_1" })
    r = res()
    await decideCandidate(
      req({ params: { id: "mc_1" }, body: { decision: "confirmed_same" } }),
      r
    )
    expect(links.decideMatchCandidate).toHaveBeenCalledWith(
      "mc_1",
      "confirmed_same",
      { actor_id: "user_1" }
    )
    links.decideMatchCandidate.mockResolvedValueOnce(undefined)
    r = res()
    await decideCandidate(
      req({ params: { id: "mc_2" }, body: { decision: "different" } }),
      r
    )
    expect(r.statusCode).toBe(404)
  })
})
