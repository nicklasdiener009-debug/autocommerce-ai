import { readdirSync, readFileSync, statSync } from "fs"
import { join, relative } from "path"

/**
 * B181-01: docs/security/route-auth-matrix.yaml lists every file route with
 * its auth class. A new route without a line fails; an admin route is never
 * public (only the Medusa built-in GET /admin/feature-flags is, and it is
 * not a file route here); no route file opts out of Medusa's authentication.
 */
const API = join(__dirname, "..")
const MATRIX = join(
  __dirname,
  "../../../../../docs/security/route-auth-matrix.yaml"
)
const CLASSES = ["public", "customer", "admin", "order-link-token"]

type Entry = { route: string; auth: string; method?: string }

function parse(section: string): Entry[] {
  const lines = readFileSync(MATRIX, "utf8").split("\n")
  const start = lines.indexOf(`${section}:`)
  const out: Entry[] = []
  for (const l of lines.slice(start + 1)) {
    if (/^\S/.test(l)) break
    const m = l.match(
      /^\s+- \{route: "([^"]+)"(?:, method: (\w+))?, auth: ([\w-]+)/
    )
    if (m) out.push({ route: m[1], method: m[2], auth: m[3] })
  }
  return out
}

function files(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) {
      if (e !== "__tests__") files(p, out)
    } else out.push(p)
  }
  return out
}

const routeFiles = files(API).filter((f) => f.endsWith("/route.ts"))
const urls = routeFiles
  .map((f) => "/" + relative(API, f).replace(/\/route\.ts$/, ""))
  .sort()
const matrix = parse("routes")

describe("route auth matrix", () => {
  it("has exactly one valid entry per file route", () => {
    expect(matrix.map((e) => e.route).sort()).toEqual(urls)
    expect(matrix.filter((e) => !CLASSES.includes(e.auth))).toEqual([])
  })

  it("never makes an admin route public", () => {
    const bad = matrix.filter(
      (e) => e.route.startsWith("/admin") && e.auth !== "admin"
    )
    expect(bad).toEqual([])
    const nonAdminUnderAdmin = matrix.filter(
      (e) => e.auth === "admin" && !e.route.startsWith("/admin")
    )
    expect(nonAdminUnderAdmin).toEqual([])
  })

  it("allows only GET /admin/feature-flags as a public framework admin route", () => {
    const fw = parse("framework_routes")
    const publicAdmin = fw.filter(
      (e) => e.route.startsWith("/admin") && e.auth === "public"
    )
    expect(publicAdmin.map((e) => `${e.method} ${e.route}`)).toEqual([
      "GET /admin/feature-flags",
    ])
  })

  it("no route file or middleware turns off Medusa authentication on /admin", () => {
    const optOut = routeFiles
      .filter((f) => relative(API, f).startsWith("admin/"))
      .filter((f) =>
        /export\s+const\s+AUTHENTICATE\s*=\s*false/.test(
          readFileSync(f, "utf8")
        )
      )
    expect(optOut).toEqual([])
    const mw = readFileSync(join(API, "middlewares.ts"), "utf8")
    expect(mw).not.toMatch(/allowUnauthenticated\s*:\s*true/)
  })
})
