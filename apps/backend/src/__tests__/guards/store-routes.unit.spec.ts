import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { SRC, listTs, rel, stripComments } from "./scan"

/**
 * B142-03 (b): supplier ids must not leave through any store route. The
 * response filter (B125-02, `api/guards/store-response-filter.ts`) is one
 * middleware on `/store/*` that wraps `res.json`; it is not imported per
 * handler. So the guard has two halves:
 * 1. every store route answers through `res.json` (so the filter wraps it);
 *    a handler that writes with `res.send/write/end/sendFile` bypasses it
 *    unless listed here with the reason its output is an allow-listed shape;
 * 2. once the filter exists, middlewares.ts registers it for `/store/*`
 *    before any other `/store` middleware. (Skipped, loudly, until B125-02
 *    is on the branch under test.)
 */
const RAW_WRITE =
  /\bres\s*(?:\.\s*status\s*\([^)]*\)\s*(?:\.\s*type\s*\([^)]*\)\s*)?)?\.\s*(send|write|end|sendFile|redirect)\s*\(/g

const ALLOWED_RAW: Record<string, string> = {
  "api/store/ac/feed/route.ts":
    "product feed XML/TSV built field by field (sku, title, link, price, brand, gtin, shipping); reviewed in B125-02",
}

export const rawWrites = (source: string) =>
  [...stripComments(source).matchAll(RAW_WRITE)].map((m) => m[1])

describe("B142-03 store routes and the supplier-id response filter", () => {
  it("the scanner flags raw response writes", () => {
    expect(rawWrites("res.status(200).send(x)")).toEqual(["send"])
    expect(rawWrites('res.status(200).type("a/b").send(x)')).toEqual(["send"])
    expect(rawWrites("res.end()")).toEqual(["end"])
    expect(rawWrites("res.status(200).json({a:1})")).toEqual([])
  })

  it("no store route handler writes around res.json (the filter wraps res.json)", () => {
    const bad = listTs(join(SRC, "api/store"))
      .filter((f) => /route\.ts$/.test(f))
      .filter((f) => rawWrites(readFileSync(f, "utf8")).length > 0)
      .map(rel)
      .filter((f) => !(f in ALLOWED_RAW))
    expect(bad).toEqual([])
  })

  it("every allow-listed raw writer still exists and still writes raw (no stale entries)", () => {
    for (const f of Object.keys(ALLOWED_RAW))
      expect(
        rawWrites(readFileSync(join(SRC, f), "utf8")).length
      ).toBeGreaterThan(0)
  })

  const filterFile = join(SRC, "api/guards/store-response-filter.ts")
  const maybe = existsSync(filterFile) ? it : it.skip
  maybe("the filter is the first middleware registered for /store/*", () => {
    const src = stripComments(
      readFileSync(join(SRC, "api/middlewares.ts"), "utf8")
    )
    expect(src).toMatch(/store-response-filter/)
    const idx = (re: RegExp) => src.search(re)
    const filterAt = idx(
      /matcher:\s*["'`]\/store\/\*["'`][^}]*storeResponseFilter|storeResponseFilter[^}]*matcher:\s*["'`]\/store\/\*["'`]/s
    )
    expect(filterAt).toBeGreaterThan(-1)
    const firstStore = idx(/matcher:\s*["'`]\/store\b/)
    expect(filterAt).toBeLessThanOrEqual(firstStore)
  })
})
