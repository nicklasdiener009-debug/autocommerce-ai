import { readdirSync, readFileSync, statSync, writeFileSync } from "fs"
import { dirname, join, relative } from "path"
import config from "../middlewares"

/**
 * B156-02 whole-tree route inventory, kept as a guard.
 *
 * Every custom route file under src/api is mapped to its URL and exported
 * methods, then matched against middlewares.ts with Express 5's own Layer
 * matcher (Medusa registers route middlewares with router[method] after
 * toExpressPath), so case-insensitivity, trailing slashes and `/*` work as in
 * production. Rules:
 *  - every public route (store, hooks, ready, health) has a rate limiter on
 *    every method it exports;
 *  - every /admin/ac route has a rate limiter on every method it exports;
 *  - every /store route passes the store response filter;
 *  - every /admin/ac route passes the live-actor check, and every /admin/ac
 *    mutation the durable audit middleware.
 * ROUTE_INVENTORY_OUT=<file> writes the full table (markdown) for reports.
 */
const API = join(__dirname, "..")
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const

// Express 5 Layer and Medusa's matcher conversion, resolved the same way
// Medusa resolves them (neither is a direct dependency of the backend).
const framework = require.resolve("@medusajs/framework")
const expressMain = require.resolve("express", { paths: [framework] })
const routerMain = require.resolve("router", { paths: [expressMain] })
const Layer = require(join(routerMain, "..", "lib", "layer.js"))
const { toExpressPath } = require(
  join(framework, "..", "http", "utils", "to-express-path.js")
)

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (name === "__tests__") return []
    if (statSync(p).isDirectory()) return routeFiles(p)
    return name === "route.ts" ? [p] : []
  })
}

/** `admin/ac/x/[id]/route.ts` -> `/admin/ac/x/id_SAMPLE01`. */
function samplePath(file: string): string {
  const rel = relative(API, file).replace(/\/?route\.ts$/, "")
  return (
    "/" +
    rel
      .split("/")
      .filter((s) => s && !/^\(.*\)$/.test(s))
      .map((s) => (/^\[.*\]$/.test(s) ? "zz_SAMPLE01" : s))
      .join("/")
  )
}

function exported(src: string): string[] {
  const re = new RegExp(
    `export\\s+(?:async\\s+function|function|const)\\s+(${METHODS.join("|")})\\b`,
    "g"
  )
  return [...new Set([...src.matchAll(re)].map((m) => m[1]))]
}

type Entry = {
  matcher: unknown
  method?: string[]
  methods?: string[]
  middlewares?: Function[]
}

function matches(e: Entry, method: string, path: string): boolean {
  const verbs = e.method ?? e.methods
  if (verbs && !verbs.map((v) => v.toUpperCase()).includes(method)) return false
  const layer = new Layer(
    toExpressPath(e.matcher),
    { sensitive: false, strict: false, end: true },
    () => undefined
  )
  return Boolean(layer.match(path))
}

function chain(method: string, path: string): string[] {
  return ((config.routes ?? []) as Entry[])
    .filter((e) => matches(e, method, path))
    .flatMap((e) => (e.middlewares ?? []).map((m) => m?.name || "anonymous"))
}

/** The route's own source plus the relative modules it imports (one level). */
function withImports(file: string, src: string): string {
  const out = [src]
  for (const m of src.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g)) {
    for (const cand of [m[1] + ".ts", join(m[1], "index.ts")]) {
      try {
        out.push(readFileSync(join(dirname(file), cand), "utf8"))
        break
      } catch {
        // not this form
      }
    }
  }
  return out.join("\n")
}

/**
 * Public routes without a limiter, on purpose. Each needs a reason.
 * product-redirect: called server-side by the storefront (one IP for every
 * shopper), one indexed lookup, cacheable 15 min; a per-IP limit would
 * throttle the storefront itself.
 */
const UNLIMITED_OK = new Set(["GET /store/ac/product-redirect"])

const isLimiter = (n: string) => /rate.?limit|limiter|failurelimit/i.test(n)

type Row = {
  file: string
  method: string
  path: string
  cls: "admin-ac" | "admin-core" | "store" | "public"
  chain: string[]
  limited: boolean
  source: string
}

function inventory(): Row[] {
  return routeFiles(API).flatMap((f) => {
    const src = readFileSync(f, "utf8")
    const path = samplePath(f)
    const cls: Row["cls"] = path.startsWith("/admin/ac/")
      ? "admin-ac"
      : path.startsWith("/admin/")
        ? "admin-core"
        : path.startsWith("/store/")
          ? "store"
          : "public"
    return exported(src).map((method) => {
      const c = chain(method, path)
      return {
        file: relative(API, f),
        method,
        path,
        cls,
        chain: c,
        // A limiter in the chain, or one the handler applies itself.
        limited:
          c.some(isLimiter) ||
          /\bcheckLimit\(|\bconsumeLimit\(/.test(withImports(f, src)),
        source: src,
      }
    })
  })
}

describe("route inventory (B156-02)", () => {
  const rows = inventory()

  afterAll(() => {
    const out = process.env.ROUTE_INVENTORY_OUT
    if (!out) return
    const auth = (r: Row) =>
      r.cls === "public"
        ? "public"
        : r.cls === "store"
          ? "publishable key"
          : /requireUser\(|actor_type === "user"/.test(r.source)
            ? "admin user only"
            : "admin user or key"
    const scope = (r: Row) =>
      /store_id|requireStore|storeScope|sales_channel_id|params\.id/.test(
        r.source
      )
        ? "yes"
        : "-"
    const lines = [
      "| method | path | class | auth | store scope | rate limit | filter | audit |",
      "|---|---|---|---|---|---|---|---|",
      ...rows.map(
        (r) =>
          `| ${r.method} | ${r.path} | ${r.cls} | ${auth(r)} | ${scope(r)} | ${
            r.limited ? "yes" : "NO"
          } | ${r.chain.includes("storeResponseFilter") ? "store" : "-"} | ${
            r.chain.includes("adminMutationAudit") ? "durable" : "-"
          } |`
      ),
    ]
    writeFileSync(out, lines.join("\n") + "\n")
  })

  it("finds the routes (guards the enumeration itself)", () => {
    expect(rows.length).toBeGreaterThan(200)
    expect(rows.filter((r) => r.cls === "public").length).toBeGreaterThan(1)
  })

  it("matching follows Express: case-insensitive, trailing slash", () => {
    const e = { matcher: "/admin/ac/finance/*", method: ["GET"] }
    expect(matches(e, "GET", "/ADMIN/AC/Finance/x")).toBe(true)
    expect(matches(e, "GET", "/admin/ac/finance/x/")).toBe(true)
    expect(matches(e, "POST", "/admin/ac/finance/x")).toBe(false)
  })

  it("every public and store /ac route method is rate limited", () => {
    const gaps = rows
      .filter((r) => r.cls === "public" || r.path.startsWith("/store/ac/"))
      .filter((r) => !r.limited)
      .map((r) => `${r.method} ${r.path}`)
      .filter((k) => !UNLIMITED_OK.has(k))
    expect(gaps).toEqual([])
  })

  it("every /admin/ac route method is rate limited", () => {
    const gaps = rows
      .filter((r) => r.cls === "admin-ac" && !r.limited)
      .map((r) => `${r.method} ${r.path}`)
    expect(gaps).toEqual([])
  })

  it("every /store route passes the store response filter", () => {
    const gaps = rows
      .filter(
        (r) => r.cls === "store" && !r.chain.includes("storeResponseFilter")
      )
      .map((r) => `${r.method} ${r.path}`)
    expect(gaps).toEqual([])
  })

  it("every /admin/ac route passes the live-actor check; mutations the durable audit", () => {
    const ac = rows.filter((r) => r.cls === "admin-ac")
    expect(
      ac.filter((r) => !r.chain.includes("liveAdminActor")).map((r) => r.path)
    ).toEqual([])
    expect(
      ac
        .filter((r) => r.method !== "GET")
        .filter((r) => !r.chain.includes("adminMutationAudit"))
        .map((r) => `${r.method} ${r.path}`)
    ).toEqual([])
  })
})
