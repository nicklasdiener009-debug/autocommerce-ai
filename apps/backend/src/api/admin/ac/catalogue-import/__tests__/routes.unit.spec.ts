import { CATALOGUE_IMPORT_MODULE } from "../../../../../modules/catalogue-import"
import { POST as importPost } from "../route"
import { GET as listRuns } from "../runs/route"
import { GET as getRun } from "../runs/[id]/route"
import { importBodySchema } from "../shared"

const runImport = jest.fn()
jest.mock("../../../../../modules/catalogue-import/lib/run", () => ({
  runImport: (...a: unknown[]) => runImport(...a),
  storedReport: (run: any) => ({ ...run.report, id: run.id }),
}))
jest.mock("../../../../../modules/catalogue-import/lib/report", () => ({
  reportCsv: (r: any) => `csv:${r.id}`,
}))

const res = () => {
  const r: any = { statusCode: 200, body: undefined, headers: {} }
  r.status = (s: number) => ((r.statusCode = s), r)
  r.json = (b: unknown) => ((r.body = b), r)
  r.setHeader = (k: string, v: string) => ((r.headers[k] = v), r)
  r.send = (b: unknown) => ((r.body = b), r)
  return r
}
const runs = { listCatalogueImportRuns: jest.fn() }
const scope = {
  resolve: (k: string) => (k === CATALOGUE_IMPORT_MODULE ? runs : undefined),
}
const req = (over: Record<string, unknown> = {}) =>
  ({ params: {}, query: {}, body: {}, scope, ...over }) as any

beforeEach(() => jest.resetAllMocks())

describe("POST /admin/ac/catalogue-import", () => {
  it("rejects a malformed body with 400 and never runs the import", async () => {
    for (const body of [
      undefined,
      {},
      { content: "" },
      { content: "a,b", apply: "yes" },
      { content: "a,b", stray: 1 },
      { content: "a,b", format: "xml" },
      { content: "a,b", filename: "x".repeat(201) },
    ]) {
      const r = res()
      await importPost(req({ body }), r)
      expect(r.statusCode).toBe(400)
      expect(r.body.code).toBe("invalid_request")
    }
    expect(runImport).not.toHaveBeenCalled()
  })

  it("names the offending field in the message", async () => {
    const r = res()
    await importPost(req({ body: { content: "a", apply: "yes" } }), r)
    expect(r.body.message).toMatch(/^apply:/)
  })

  it("runs a preview by default and answers 200 with the report", async () => {
    runImport.mockResolvedValue({ mode: "preview" })
    const r = res()
    await importPost(req({ body: { content: "a,b", format: "csv" } }), r)
    expect(runImport).toHaveBeenCalledWith(scope, {
      content: "a,b",
      format: "csv",
    })
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({ report: { mode: "preview" } })
  })

  it("answers 409 while another import runs and 400 for other fatals", async () => {
    runImport.mockResolvedValueOnce({ fatal: { code: "import_in_progress" } })
    let r = res()
    await importPost(req({ body: { content: "x" } }), r)
    expect(r.statusCode).toBe(409)
    runImport.mockResolvedValueOnce({ fatal: { code: "file_too_large" } })
    r = res()
    await importPost(req({ body: { content: "x" } }), r)
    expect(r.statusCode).toBe(400)
  })

  it("lets an unexpected failure reach Medusa (no swallowed 200)", async () => {
    runImport.mockRejectedValue(new Error("db down"))
    await expect(
      importPost(req({ body: { content: "x" } }), res())
    ).rejects.toThrow("db down")
  })
})

describe("importBodySchema", () => {
  it("accepts every optional flag", () => {
    expect(
      importBodySchema.safeParse({
        content: "x",
        format: "json",
        filename: "f.json",
        apply: true,
        confirm_updates: false,
        publish: false,
      }).success
    ).toBe(true)
  })
})

describe("GET /admin/ac/catalogue-import/runs", () => {
  it("defaults to 20, orders newest first and selects counts only", async () => {
    runs.listCatalogueImportRuns.mockResolvedValue([{ id: "cimp_1" }])
    const r = res()
    await listRuns(req(), r)
    const [filter, opts] = runs.listCatalogueImportRuns.mock.calls[0]
    expect(filter).toEqual({})
    expect(opts.take).toBe(20)
    expect(opts.order).toEqual({ started_at: "DESC" })
    expect(opts.select).not.toContain("report")
    expect(r.body).toEqual({ runs: [{ id: "cimp_1" }] })
  })

  it("caps the limit at 100 and falls back to 20 for junk", async () => {
    runs.listCatalogueImportRuns.mockResolvedValue([])
    const takes: number[] = []
    for (const limit of ["5", "500", "0", "-3", "1.5", "abc"]) {
      await listRuns(req({ query: { limit } }), res())
      takes.push(
        runs.listCatalogueImportRuns.mock.calls[
          runs.listCatalogueImportRuns.mock.calls.length - 1
        ]![1].take
      )
    }
    expect(takes).toEqual([5, 100, 20, 20, 20, 20])
  })
})

describe("GET /admin/ac/catalogue-import/runs/:id", () => {
  it("404s on malformed ids without touching the store", async () => {
    for (const id of [
      undefined,
      "",
      "run_1",
      "cimp_",
      "cimp_a-b",
      "cimp_" + "a".repeat(41),
    ]) {
      const r = res()
      await getRun(req({ params: { id } }), r)
      expect(r.statusCode).toBe(404)
      expect(r.body.code).toBe("not_found")
    }
    expect(runs.listCatalogueImportRuns).not.toHaveBeenCalled()
  })

  it("404s for an unknown run", async () => {
    runs.listCatalogueImportRuns.mockResolvedValue([])
    const r = res()
    await getRun(req({ params: { id: "cimp_abc" } }), r)
    expect(runs.listCatalogueImportRuns).toHaveBeenCalledWith({
      id: "cimp_abc",
    })
    expect(r.statusCode).toBe(404)
  })

  it("returns the stored report as JSON", async () => {
    runs.listCatalogueImportRuns.mockResolvedValue([
      { id: "cimp_abc", report: { rows: 2 } },
    ])
    const r = res()
    await getRun(req({ params: { id: "cimp_abc" } }), r)
    expect(r.body).toEqual({ report: { rows: 2, id: "cimp_abc" } })
  })

  it("returns CSV as an attachment named after the run id", async () => {
    runs.listCatalogueImportRuns.mockResolvedValue([
      { id: "cimp_abc", report: {} },
    ])
    const r = res()
    await getRun(
      req({ params: { id: "cimp_abc" }, query: { format: "csv" } }),
      r
    )
    expect(r.headers["Content-Type"]).toBe("text/csv; charset=utf-8")
    expect(r.headers["Content-Disposition"]).toBe(
      'attachment; filename="cimp_abc.csv"'
    )
    expect(r.body).toBe("csv:cimp_abc")
  })
})
