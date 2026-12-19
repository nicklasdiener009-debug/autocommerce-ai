import { readFileSync } from "node:fs"
import { join } from "node:path"
import { CC_PAGES } from "../ac-pages"

// The admin smoke (apps/storefront/e2e/admin-smoke.spec.ts) keeps its own
// page list because it cannot import admin code. This test fails when a page
// is added to CC_PAGES without being added to the smoke (B164-05).
describe("admin smoke covers every control-centre page", () => {
  const spec = readFileSync(
    join(__dirname, "../../../../../storefront/e2e/admin-smoke.spec.ts"),
    "utf8"
  )
  const listed = new Set(
    [...spec.matchAll(/^\s*"(\/control-centre[^"]*)",?\s*$/gm)].map((m) => m[1])
  )
  it.each(CC_PAGES.map((p) => p.path))("%s is in the smoke", (path) => {
    expect(listed.has(path)).toBe(true)
  })
  it("lists no page the control centre does not have", () => {
    const known = new Set<string>(CC_PAGES.map((p) => p.path))
    expect([...listed].filter((p) => !known.has(p))).toEqual([])
  })
})
