import { readdirSync, readFileSync, statSync } from "fs"
import { join, relative } from "path"
import config from "../../../middlewares"
import { SENSITIVE_READ_PATHS, adminSensitiveReadAudit } from "../audit"

/**
 * B156-02: admin reads of customer personal data leave the same audit record
 * as a mutation (log line + durable admin_audit row).
 */
const framework = require.resolve("@medusajs/framework")
const expressMain = require.resolve("express", { paths: [framework] })
const routerMain = require.resolve("router", { paths: [expressMain] })
const Layer = require(join(routerMain, "..", "lib", "layer.js"))
const { toExpressPath } = require(
  join(framework, "..", "http", "utils", "to-express-path.js")
)

type Entry = { matcher: unknown; method?: string[]; middlewares?: Function[] }

/** Middleware names Express would run for this GET, in config order. */
function chainFor(path: string): unknown[] {
  return ((config.routes ?? []) as Entry[])
    .filter((e) => !e.method || e.method.includes("GET"))
    .filter((e) =>
      Boolean(
        new Layer(
          toExpressPath(e.matcher),
          { sensitive: false, strict: false, end: true },
          () => undefined
        ).match(path)
      )
    )
    .flatMap((e) => e.middlewares ?? [])
}

const AC = join(__dirname, "..")
function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (name === "__tests__") return []
    if (statSync(p).isDirectory()) return routeFiles(p)
    return name === "route.ts" ? [p] : []
  })
}

describe("sensitive admin reads are audited (B156-02)", () => {
  it("the listed paths get the audit middleware, case-insensitive like the routes", () => {
    for (const p of [
      "/admin/ac/privacy-requests",
      "/admin/ac/privacy-requests/pr_123456",
      "/admin/ac/exports/orders",
      "/ADMIN/AC/Exports/orders",
      "/admin/ac/order-ops/order_123456/dispute-evidence",
    ])
      expect(chainFor(p)).toContain(adminSensitiveReadAudit)
    expect(chainFor("/admin/ac/overview")).not.toContain(
      adminSensitiveReadAudit
    )
  })

  it("every /admin/ac GET route that reads e-mail or addresses is listed", () => {
    const PII = /["'`]email["'`]|shipping_address|\.email\b/
    const missing = routeFiles(AC)
      .filter((f) => {
        const src = readFileSync(f, "utf8")
        return /export\s+async\s+function\s+GET\b/.test(src) && PII.test(src)
      })
      .map(
        (f) =>
          "/admin/ac/" +
          relative(AC, f)
            .replace(/\/?route\.ts$/, "")
            .replace(/\[[^\]]+\]/g, "zz_SAMPLE01")
      )
      .filter((p) => !chainFor(p).includes(adminSensitiveReadAudit))
    expect(missing).toEqual([])
    expect(SENSITIVE_READ_PATHS.length).toBeGreaterThan(0)
  })

  function run(method: string, status = 200) {
    const lines: string[] = []
    const create = jest.fn().mockResolvedValue({})
    let finish: () => void = () => {}
    const req: any = {
      method,
      originalUrl:
        "/admin/ac/exports/orders?store_id=sc_A&from=2026-01-01T00:00:00Z",
      auth_context: { actor_id: "apk_01ABCDEF", actor_type: "api-key" },
      body: {},
      query: { store_id: "sc_A", from: "2026-01-01T00:00:00Z" },
      scope: {
        resolve: (k: string) =>
          k === "admin_audit"
            ? { createAdminAudits: create }
            : { info: (m: string) => lines.push(m) },
      },
    }
    const res: any = {
      statusCode: status,
      once: (_: string, cb: () => void) => (finish = cb),
    }
    let nexted = 0
    adminSensitiveReadAudit(req, res, () => nexted++)
    finish()
    return { lines, create, nexted }
  }

  it("a GET writes the log line and one durable row (actor, store, status), no query values", async () => {
    const { lines, create, nexted } = run("GET", 200)
    await new Promise((r) => setImmediate(r))
    expect(nexted).toBe(1)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("admin.sensitive_read")
    expect(lines[0]).toContain("apk_01ABCDEF")
    expect(lines[0]).not.toContain("2026-01-01")
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0][0]).toMatchObject({
      actor_type: "api-key",
      actor_id: "apk_01ABCDEF",
      method: "GET",
      route: "admin.ac.exports.orders",
      store_id: "sc_A",
      status: 200,
    })
  })

  it("a refused read is recorded with its status; other methods are left to the mutation audit", async () => {
    const refused = run("GET", 403)
    await new Promise((r) => setImmediate(r))
    expect(refused.create.mock.calls[0][0].status).toBe(403)
    const post = run("POST")
    expect(post.lines).toEqual([])
    expect(post.create).not.toHaveBeenCalled()
    expect(post.nexted).toBe(1)
  })
})
