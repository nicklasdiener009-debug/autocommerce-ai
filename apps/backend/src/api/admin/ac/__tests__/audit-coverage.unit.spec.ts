import fs from "fs"
import path from "path"
import middlewares from "../../../middlewares"
import { ADMIN_AC_PATH } from "../live-actor"
import {
  AUDITED_METHODS,
  adminMutationAudit,
  routePattern,
} from "../audit"

const ADMIN_DIR = path.resolve(__dirname, "../..")

function routeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === "__tests__" ? [] : routeFiles(p)
    return e.name === "route.ts" ? [p] : []
  })
}

const MUTATION = /export\s+(?:async\s+function|const)\s+(POST|PUT|PATCH|DELETE)\b/g

describe("admin mutation audit coverage (B128-03)", () => {
  const mutations = routeFiles(ADMIN_DIR).flatMap((f) =>
    [...fs.readFileSync(f, "utf8").matchAll(MUTATION)].map((m) => ({
      file: path.relative(ADMIN_DIR, f),
      method: m[1],
    }))
  )

  it("finds the admin mutation routes (guards the enumeration itself)", () => {
    expect(mutations.length).toBeGreaterThan(100)
  })

  it("every admin mutation route lives under /admin/ac, where the audit middleware is mounted", () => {
    const outside = mutations.filter((m) => !m.file.startsWith("ac/"))
    expect(outside).toEqual([])
  })

  it("the audit middleware is mounted on ADMIN_AC_PATH for every mutating method, after the actor check", () => {
    const routes = (middlewares as any).routes as any[]
    const actorIdx = routes.findIndex(
      (r) =>
        r.matcher === ADMIN_AC_PATH &&
        r.middlewares.some((m: any) => m.name === "liveAdminActor")
    )
    const auditIdx = routes.findIndex((r) =>
      r.middlewares.some((m: any) => m === adminMutationAudit)
    )
    expect(actorIdx).toBeGreaterThanOrEqual(0)
    expect(auditIdx).toBeGreaterThan(actorIdx)
    expect(routes[auditIdx].matcher).toBe(ADMIN_AC_PATH)
    expect([...routes[auditIdx].methods].sort()).toEqual(
      [...AUDITED_METHODS].sort()
    )
    const verbs = new Set(mutations.map((m) => m.method))
    for (const v of verbs) expect(AUDITED_METHODS).toContain(v)
  })
})

describe("adminMutationAudit", () => {
  function run(
    method: string,
    over: Record<string, unknown> = {},
    status = 200
  ) {
    const lines: string[] = []
    let finish: () => void = () => {}
    const req: any = {
      method,
      originalUrl: "/admin/ac/suppliers/sup_abc12345/sync?token=secret123",
      auth_context: { actor_id: "user_01ABC", actor_type: "user" },
      body: { store_id: "store_1", api_key: "sk_live_xxx", note: "free text" },
      query: {},
      scope: { resolve: () => ({ info: (m: string) => lines.push(m) }) },
      ...over,
    }
    const res: any = {
      statusCode: status,
      once: (_: string, cb: () => void) => (finish = cb),
    }
    let nexted = 0
    adminMutationAudit(req, res, () => nexted++)
    finish()
    return { lines, nexted }
  }

  it("logs actor, store, route pattern, ids and status; never body, query or secrets", () => {
    const { lines, nexted } = run("POST")
    expect(nexted).toBe(1)
    expect(lines).toHaveLength(1)
    const l = lines[0]
    expect(l).toContain("admin.mutation")
    expect(l).toContain("user_01ABC")
    expect(l).toContain("store_1")
    expect(l).toContain("admin.ac.suppliers.:id.sync")
    expect(l).toContain("sup_abc12345")
    expect(l).toContain("200")
    expect(l).not.toMatch(/secret123|sk_live|free text|token/)
  })

  it("logs failed mutations too (status kept) and ignores GET", () => {
    expect(run("DELETE", {}, 403).lines[0]).toContain("403")
    expect(run("GET").lines).toHaveLength(0)
  })

  it("never breaks the request when the logger is missing", () => {
    const { nexted } = run("POST", {
      scope: {
        resolve: () => {
          throw new Error("no logger")
        },
      },
    })
    expect(nexted).toBe(1)
  })

  it("routePattern masks ids and drops the query", () => {
    expect(routePattern("/admin/ac/exceptions/exc_ABCDEF123/dismiss?x=1")).toBe(
      "admin.ac.exceptions.:id.dismiss"
    )
  })
})
