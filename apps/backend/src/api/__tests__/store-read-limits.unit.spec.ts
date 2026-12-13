import { capCatalogueLimit, maxPageSize } from "../guards/store-read-limits"

const mkRes = () => {
  const headers: Record<string, string> = {}
  const varied: string[] = []
  return {
    headers,
    varied,
    setHeader: (k: string, v: string) => void (headers[k] = v),
    vary: (h: string) => void varied.push(h),
  } as any
}

afterEach(() => {
  delete process.env.STORE_MAX_PAGE_SIZE
})

describe("capCatalogueLimit", () => {
  it("clamps a huge string limit in query and validatedQuery", () => {
    const req: any = {
      query: { limit: "1000" },
      validatedQuery: { limit: 1000 },
    }
    const next = jest.fn()
    capCatalogueLimit(req, mkRes(), next)
    expect(req.query.limit).toBe("100")
    expect(req.validatedQuery.limit).toBe(100)
    expect(next).toHaveBeenCalledTimes(1)
  })
  it("clamps the pagination take Medusa's handler uses", () => {
    const req: any = {
      query: { limit: "1000" },
      queryConfig: { pagination: { take: 1000, skip: 0 } },
    }
    capCatalogueLimit(req, mkRes(), jest.fn())
    expect(req.queryConfig.pagination).toEqual({ take: 100, skip: 0 })
  })
  it("leaves small, missing and non-numeric limits alone", () => {
    for (const q of [{ limit: "12" }, {}, { limit: "abc" }]) {
      const req: any = { query: { ...q } }
      capCatalogueLimit(req, mkRes(), jest.fn())
      expect(req.query).toEqual(q)
    }
  })
  it("honours STORE_MAX_PAGE_SIZE and ignores invalid values", () => {
    process.env.STORE_MAX_PAGE_SIZE = "20"
    expect(maxPageSize()).toBe(20)
    process.env.STORE_MAX_PAGE_SIZE = "0"
    expect(maxPageSize()).toBe(100)
  })
})

describe("no catalogue Cache-Control (B153-04)", () => {
  it("the guards expose no cache header and no route sets one", () => {
    const { readFileSync } = require("node:fs")
    const { join } = require("node:path")
    const guards = readFileSync(
      join(__dirname, "../guards/store-read-limits.ts"),
      "utf8"
    )
    const mw = readFileSync(join(__dirname, "../middlewares.ts"), "utf8")
    expect(guards).not.toMatch(/setHeader\(\s*"Cache-Control"/)
    expect(guards).not.toMatch(/STORE_CATALOGUE_CACHE_SECONDS/)
    expect(mw).not.toMatch(/catalogueCacheHeader|Cache-Control/)
  })
})
