import { readdirSync, readFileSync, statSync } from "fs"
import { join, relative } from "path"
import config from "../../../middlewares"

/**
 * B122-04 admin authz sweep, kept as a guard: every custom admin route stays
 * behind Medusa's admin authentication and the live-actor middleware.
 */
const ROOT = join(__dirname, "..")

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (name === "__tests__") return []
    if (statSync(p).isDirectory()) return routeFiles(p)
    return name === "route.ts" ? [p] : []
  })
}

describe("admin /ac route authentication (B122-04)", () => {
  const files = routeFiles(ROOT)

  it("finds the route files", () => {
    expect(files.length).toBeGreaterThan(150)
  })

  it("no route opts out of Medusa's admin authentication", () => {
    const optOut = files.filter((f) =>
      /export\s+const\s+AUTHENTICATE\b/.test(readFileSync(f, "utf8"))
    )
    expect(optOut.map((f) => relative(ROOT, f))).toEqual([])
  })

  it("the live-actor middleware covers every /admin/ac route", () => {
    const entry = (config.routes ?? []).find(
      (r: any) => r.matcher === "/admin/ac/*"
    ) as any
    expect(entry).toBeDefined()
    expect(entry.method).toBeUndefined()
    expect(
      (entry.middlewares ?? []).map((m: { name: string }) => m.name)
    ).toContain("liveAdminActor")
  })

  it("no middleware entry turns authentication off for an admin path", () => {
    const off = (config.routes ?? []).filter(
      (r: any) =>
        String(r.matcher).startsWith("/admin") && r.authenticate === false
    )
    expect(off).toEqual([])
  })
})
