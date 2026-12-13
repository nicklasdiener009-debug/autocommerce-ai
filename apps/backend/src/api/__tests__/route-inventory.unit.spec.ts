import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

/**
 * Route inventory (B147-05c): every route.ts under src/api belongs to a
 * classified area. `admin`: Medusa admin auth (user session or secret API
 * key) applies to all of /admin, plus the guards in middlewares.ts.
 * `store`: publishable-key store scope. `health`: public, no data.
 * A route in an area that is not listed below is UNCLASSIFIED and fails
 * this test, so a newly merged group cannot ship without being placed.
 */
const ADMIN = [
  "alerts",
  "approvals",
  "catalogue-import",
  "commerce-ceo",
  "exceptions",
  "finance",
  "governance",
  "launch",
  "lifecycle",
  "marketing",
  "measurement",
  "monitoring",
  "order-ops",
  "overview",
  "post-purchase",
  "pricing",
  "privacy-requests",
  "research",
  "store-registry",
  "stores",
  "supplier-orders",
  "suppliers",
  "support",
  "validation",
]
const STORE = [
  "checkout",
  "feed",
  "marketing",
  "orders",
  "self-service",
  "storefront-config",
  "support",
]
const HEALTH = ["ready"]

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]
const root = join(__dirname, "..")

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (n === "__tests__" || n === "node_modules") continue
    const p = join(dir, n)
    if (statSync(p).isDirectory()) routeFiles(p, out)
    else if (/^route\.(ts|js)$/.test(n)) out.push(p)
  }
  return out
}

function classify(rel: string): "admin" | "store" | "health" | null {
  const [a, b, c] = rel.split("/")
  if (a === "admin" && b === "ac" && ADMIN.includes(c)) return "admin"
  if (a === "store" && b === "ac" && STORE.includes(c)) return "store"
  if (a === "ready" && HEALTH.includes(a)) return "health"
  return null
}

const routes = routeFiles(root)
  .map((p) => relative(root, p).split("\\").join("/"))
  .sort()

describe("route inventory (B147-05c)", () => {
  it("finds the routes (sanity)", () => {
    expect(routes.length).toBeGreaterThan(150)
  })
  it("has 0 unclassified routes", () => {
    const unclassified = routes.filter((r) => classify(r) === null)
    expect(unclassified).toEqual([])
  })
  it("every route exports only known HTTP methods and at least one", () => {
    const bad: string[] = []
    for (const r of routes) {
      const src = readFileSync(join(root, r), "utf8")
      const names = [
        ...src.matchAll(/export (?:async )?(?:function|const) ([A-Z]+)\b/g),
      ].map((m) => m[1])
      if (names.length === 0 || names.some((n) => !METHODS.includes(n)))
        bad.push(`${r}: ${names.join(",") || "no method"}`)
    }
    expect(bad).toEqual([])
  })
  it("area counts stay plausible (admin, store, one health route)", () => {
    const count = { admin: 0, store: 0, health: 0 }
    for (const r of routes) count[classify(r)!]++
    expect(count.store).toBeGreaterThan(10)
    expect(count.admin).toBeGreaterThan(150)
    expect(count.health).toBe(1)
  })
})
