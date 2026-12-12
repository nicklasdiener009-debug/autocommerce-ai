import { Modules } from "@medusajs/framework/utils"
import { CommerceAnalyticsError } from "../../../../../modules/commerce-analytics"
import { MeasurementReadError } from "../../../../../lib/analytics/read/errors"
import { GET as getProducts } from "../products/route"
import { POST as postEntry } from "../entries/route"
import { POST as postReport } from "../reports/route"
import { GET as getReport } from "../reports/[id]/route"
import { entryBody, productsQuery, reportBody, sendError } from "../shared"

const measurement = {
  store_id: "sc_1",
  market: "nl",
  from: "2026-10-01",
  to: "2026-10-31",
  period_start: "2026-09-30T22:00:00.000Z",
  period_end: "2026-10-31T23:00:00.000Z",
  rule_version: "measurement-v1",
  products: [],
  test_data: true,
}
const build = jest.fn(async () => measurement)
jest.mock("../../../../../lib/analytics/read", () => {
  const actual = jest.requireActual("../../../../../lib/analytics/read")
  return {
    ...actual,
    buildMeasurement: (...a: unknown[]) => (build as any)(...a),
    cartCountsWiring: async (_c: unknown, id: string) =>
      id === "sc_1" ? { store: "store_1", ports: {} } : undefined,
    containerMeasurementSource: () => ({
      storeExists: async (id: string) => id === "sc_1",
    }),
  }
})

const row = {
  id: "mrep_1",
  store_id: "sc_1",
  market: "nl",
  period_from: new Date("2026-09-30T22:00:00.000Z"),
  period_to: new Date("2026-10-31T22:59:59.999Z"),
  rule_version: "measurement-v1",
  generated_at: new Date("2026-12-01T00:00:00.000Z"),
  body: { products: [] },
}

function call(
  handler: (req: any, res: any) => Promise<void>,
  req: {
    query?: unknown
    body?: unknown
    params?: Record<string, string>
    auth?: unknown
  },
  analytics: Record<string, jest.Mock> = {}
) {
  const out: { status: number; body: any } = { status: 200, body: undefined }
  const res = {
    status(s: number) {
      out.status = s
      return res
    },
    json(b: unknown) {
      out.body = b
      return res
    },
  }
  const modules: Record<string, unknown> = {
    [Modules.USER]: {
      listUsers: async ({ id }: { id: string }) =>
        id === "user_1" ? [{ id }] : [],
    },
    commerce_analytics: analytics,
  }
  const full = {
    query: req.query,
    body: req.body,
    params: req.params ?? {},
    auth_context: req.auth ?? { actor_type: "user", actor_id: "user_1" },
    scope: { resolve: (k: string) => modules[k] },
  }
  return handler(full, res).then(() => out)
}

const KEY = { actor_type: "api-key", actor_id: "apk_1" }
const PERIOD = {
  store_id: "sc_1",
  market: "nl",
  from: "2026-10-01",
  to: "2026-10-31",
}
const ENTRY = {
  kind: "refund_minor",
  store_id: "sc_1",
  order_line_id: "ordli_1",
  value: "500",
  source_note_code: "stripe_dashboard",
}

beforeEach(() => build.mockClear())

describe("measurement schemas", () => {
  it("accepts a period and refuses extra fields, bad days and long periods", () => {
    expect(productsQuery.safeParse(PERIOD).success).toBe(true)
    expect(reportBody.safeParse({ ...PERIOD, to: "2027-10-01" }).success).toBe(
      true
    )
    for (const bad of [
      { ...PERIOD, email: "a@b.c" },
      { ...PERIOD, cart_id: "cart_1" },
      { ...PERIOD, market: "fr" },
      { ...PERIOD, from: "2026-02-30" },
      { ...PERIOD, from: "2026-11-01" },
      { ...PERIOD, to: "2027-10-02" },
      { ...PERIOD, store_id: "bad id" },
    ])
      expect(productsQuery.safeParse(bad).success).toBe(false)
  })
  it("needs a store, a known kind and a fixed source code for an entry", () => {
    expect(entryBody.safeParse(ENTRY).success).toBe(true)
    for (const bad of [
      { ...ENTRY, store_id: undefined },
      { ...ENTRY, kind: "price" },
      { ...ENTRY, source_note_code: "free text" },
      { ...ENTRY, note: "x" },
      { ...ENTRY, value: "1".repeat(33) },
    ])
      expect(entryBody.safeParse(bad).success).toBe(false)
  })
})

describe("GET products", () => {
  it("returns the measurement of the period", async () => {
    const r = await call(getProducts, { query: PERIOD, auth: KEY })
    expect(r).toEqual({ status: 200, body: { measurement } })
    expect(build).toHaveBeenCalledWith(
      expect.anything(),
      PERIOD,
      expect.any(Date),
      { store: "store_1", ports: {} }
    )
  })
  it("answers 422 period_too_large without a partial result", async () => {
    build.mockImplementationOnce(async () => {
      throw new MeasurementReadError("period_too_large", 422, "too many lines")
    })
    expect(await call(getProducts, { query: PERIOD })).toEqual({
      status: 422,
      body: { code: "period_too_large", message: "too many lines" },
    })
  })
  it("answers 400 for a bad query and 404 for an unknown store", async () => {
    expect(
      (await call(getProducts, { query: { ...PERIOD, from: "x" } })).status
    ).toBe(400)
    expect((await call(getProducts, { query: undefined })).status).toBe(400)
    const r = await call(getProducts, {
      query: { ...PERIOD, store_id: "sc_9" },
    })
    expect(r).toEqual({
      status: 404,
      body: { code: "store_not_found", message: "store not found" },
    })
    expect(build).not.toHaveBeenCalled()
  })
})

describe("POST entries", () => {
  it("stores the entry as the signed-in user", async () => {
    const addEntry = jest.fn(async (e: any) => ({
      id: "ment_1",
      ...e,
      entered_at: new Date("2026-12-01T00:00:00Z"),
    }))
    const r = await call(postEntry, { body: ENTRY }, { addEntry })
    expect(r.status).toBe(201)
    expect(addEntry).toHaveBeenCalledWith({ ...ENTRY, entered_by: "user_1" })
    expect(r.body.entry).toMatchObject({
      id: "ment_1",
      entered_by: "user_1",
      entered_at: "2026-12-01T00:00:00.000Z",
    })
  })
  it("refuses an API key and a deleted user with 403 before reading the body", async () => {
    const addEntry = jest.fn()
    for (const auth of [
      KEY,
      { actor_type: "user", actor_id: "user_gone" },
      {},
    ]) {
      const r = await call(postEntry, { body: ENTRY, auth }, { addEntry })
      expect(r).toEqual({
        status: 403,
        body: {
          code: "forbidden",
          message: "this needs a signed-in admin user",
        },
      })
    }
    expect(addEntry).not.toHaveBeenCalled()
  })
  it("answers 400 for a bad body, 404 for an unknown store and maps storage errors", async () => {
    expect(
      (await call(postEntry, { body: { ...ENTRY, extra: 1 } })).status
    ).toBe(400)
    expect(
      (await call(postEntry, { body: { ...ENTRY, store_id: "sc_9" } })).status
    ).toBe(404)
    const addEntry = jest.fn(async () => {
      throw new CommerceAnalyticsError(
        "invalid_data",
        400,
        "value must be a non-negative integer string of at most 12 digits"
      )
    })
    expect(await call(postEntry, { body: ENTRY }, { addEntry })).toEqual({
      status: 400,
      body: {
        code: "invalid_data",
        message:
          "value must be a non-negative integer string of at most 12 digits",
      },
    })
  })
})

describe("POST reports", () => {
  it("builds and stores the measurement with an inclusive period end", async () => {
    const storeReport = jest.fn(async () => row)
    const r = await call(postReport, { body: PERIOD }, { storeReport })
    expect(storeReport).toHaveBeenCalledWith({
      store_id: "sc_1",
      market: "nl",
      period_from: "2026-09-30T22:00:00.000Z",
      period_to: new Date("2026-10-31T22:59:59.999Z"),
      rule_version: "measurement-v1",
      body: measurement,
    })
    expect(r).toEqual({
      status: 201,
      body: {
        report: {
          ...row,
          period_from: "2026-09-30T22:00:00.000Z",
          period_to: "2026-10-31T22:59:59.999Z",
          generated_at: "2026-12-01T00:00:00.000Z",
        },
      },
    })
  })
  it("refuses an API key with 403 and maps report_contains_identifier", async () => {
    const storeReport = jest.fn(async () => {
      throw new CommerceAnalyticsError(
        "report_contains_identifier",
        400,
        "report body must not contain the key orderid"
      )
    })
    expect(
      (await call(postReport, { body: PERIOD, auth: KEY }, { storeReport }))
        .status
    ).toBe(403)
    expect(storeReport).not.toHaveBeenCalled()
    expect(
      (await call(postReport, { body: PERIOD }, { storeReport })).body.code
    ).toBe("report_contains_identifier")
    expect((await call(postReport, { body: {} })).status).toBe(400)
    expect(
      (await call(postReport, { body: { ...PERIOD, store_id: "sc_9" } })).status
    ).toBe(404)
  })
})

describe("GET reports/:id", () => {
  it("returns a stored report and 404 for an unknown or malformed ID", async () => {
    const getReport_ = jest.fn(async (id: string) => {
      if (id === "mrep_1") return row
      throw new CommerceAnalyticsError(
        "report_not_found",
        404,
        "measurement report not found"
      )
    })
    const scope = { store_id: "sc_1" }
    const ok = await call(
      getReport,
      { params: { id: "mrep_1" }, query: scope, auth: KEY },
      { getReport: getReport_ }
    )
    expect(ok.body.report.id).toBe("mrep_1")
    expect(
      (
        await call(
          getReport,
          { params: { id: "mrep_2" }, query: scope },
          { getReport: getReport_ }
        )
      ).status
    ).toBe(404)
    // Contract 12 (AG-015-08c): no scope is 400, another store's is 404.
    expect(
      await call(
        getReport,
        { params: { id: "mrep_1" } },
        { getReport: getReport_ }
      )
    ).toEqual({
      status: 400,
      body: { code: "store_required", message: "store_id is required" },
    })
    expect(
      await call(
        getReport,
        { params: { id: "mrep_1" }, query: { store_id: "sc_2" } },
        { getReport: getReport_ }
      )
    ).toEqual({
      status: 404,
      body: {
        code: "report_not_found",
        message: "measurement report not found",
      },
    })
    expect(
      (
        await call(
          getReport,
          { params: { id: "mrep_1" }, query: { store_id: "../x" } },
          { getReport: getReport_ }
        )
      ).status
    ).toBe(400)
    const bad = await call(
      getReport,
      { params: { id: "../x" } },
      { getReport: getReport_ }
    )
    expect(bad).toEqual({
      status: 404,
      body: {
        code: "report_not_found",
        message: "measurement report not found",
      },
    })
    expect((await call(getReport, {}, { getReport: getReport_ })).status).toBe(
      404
    )
  })
})

describe("sendError", () => {
  it("rethrows anything that is not a coded analytics error", () => {
    expect(() => sendError({} as any, new Error("boom"))).toThrow("boom")
  })
})
