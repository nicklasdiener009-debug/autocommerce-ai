/**
 * B153-01: no async auth or scope check is called without await anywhere in
 * src/api or src/lib (routes, middlewares, guards, shared helpers).
 */
import * as fs from "fs"
import * as path from "path"
import { findUnawaitedAuthCalls } from "../auth-await"

const SRC = path.resolve(__dirname, "../../..")

function load(dirs: string[]): Map<string, string> {
  const files = new Map<string, string>()
  const walk = (abs: string) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const p = path.join(abs, e.name)
      if (e.isDirectory()) {
        if (e.name !== "node_modules") walk(p)
      } else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) {
        files.set(
          path.relative(SRC, p).split(path.sep).join("/"),
          fs.readFileSync(p, "utf8")
        )
      }
    }
  }
  for (const d of dirs) walk(path.join(SRC, d))
  return files
}

describe("unawaited async auth checks", () => {
  it("none in src/api and src/lib (production code)", () => {
    const files = load(["api", "lib"])
    const hits = findUnawaitedAuthCalls(files).filter(
      (h) => !/__tests__|\.spec\.|__fixtures__/.test(h.file)
    )
    expect(hits).toEqual([])
  })

  const shared = `
export async function requireUser(req: any, res: any): Promise<string | undefined> {
  return undefined
}
export const requireStoreScope = async (req: any) => true
export function requireSync(req: any) { return "x" }
`
  const check = (route: string) =>
    findUnawaitedAuthCalls(
      new Map([
        ["api/x/shared.ts", shared],
        ["api/x/y/route.ts", route],
      ])
    ).map((h) => `${h.name}:${h.line}`)

  it("flags a truthiness check on the Promise (the B130-08 bug)", () => {
    expect(
      check(`import { requireUser } from "../shared"
export async function POST(req: any, res: any) {
  const actor = requireUser(req, res)
  if (!actor) return
}`)
    ).toEqual(["requireUser:3"])
  })

  it("flags a discarded call, an aliased import and an arrow helper", () => {
    expect(
      check(`import { requireUser as ru, requireStoreScope } from "../shared"
export async function POST(req: any, res: any) {
  requireStoreScope(req)
  if (ru(req, res)) return
}`)
    ).toEqual(["requireStoreScope:3", "requireUser:4"])
  })

  it("accepts await, return, .then and awaited Promise.all (inline or via a const); ignores sync helpers", () => {
    expect(
      check(`import { requireUser, requireStoreScope, requireSync } from "../shared"
export async function POST(req: any, res: any) {
  const a = await requireUser(req, res)
  await Promise.all([requireStoreScope(req)])
  requireStoreScope(req).then(() => undefined)
  requireSync(req)
  const checks = [requireStoreScope(req)]
  const decided = await Promise.all(checks)
  const floating = [requireStoreScope(req)]
  return requireUser(req, res)
}
export const GET = (req: any) => requireStoreScope(req)`)
    ).toEqual(["requireStoreScope:9"]) // only the array nobody awaits
  })

  it("follows a local async helper in the same file", () => {
    expect(
      findUnawaitedAuthCalls(
        new Map([
          [
            "api/z/route.ts",
            `async function assertAdmin(req: any) { return true }
export async function POST(req: any) { if (!assertAdmin(req)) return }`,
          ],
        ])
      ).map((h) => h.name)
    ).toEqual(["assertAdmin"])
  })

  describe("helpers reached through shared files (IR-W2-169 M1)", () => {
    const finance = `export async function requireUser(req: any, res: any): Promise<string | undefined> {
  return undefined
}`
    const run = (files: [string, string][]) =>
      findUnawaitedAuthCalls(new Map(files)).map(
        (h) => `${h.file}:${h.line}:${h.name}`
      )
    const refundRoute = `import { requireUser } from "../shared"
export async function POST(req: any, res: any) {
  const user = requireUser(req, res)
  if (!user) return
}`

    it("a barrel re-export, as post-purchase/shared.ts does (planted violation)", () => {
      expect(
        run([
          ["api/admin/ac/finance/shared.ts", finance],
          [
            "api/admin/ac/post-purchase/shared.ts",
            `export { requireUser } from "../finance/shared"`,
          ],
          ["api/admin/ac/post-purchase/refunds/route.ts", refundRoute],
        ])
      ).toEqual(["api/admin/ac/post-purchase/refunds/route.ts:3:requireUser"])
    })

    it("a renamed re-export two levels deep, and export *", () => {
      expect(
        run([
          ["api/a/finance.ts", finance],
          [
            "api/a/mid.ts",
            `export { requireUser as requireAdmin } from "./finance"`,
          ],
          ["api/a/shared.ts", `export * from "./mid"`],
          [
            "api/a/b/route.ts",
            `import { requireAdmin } from "../shared"
export async function POST(req: any, res: any) { if (requireAdmin(req, res)) return }`,
          ],
        ])
      ).toEqual(["api/a/b/route.ts:2:requireAdmin"])
    })

    it("import then export, a non-async wrapper, and a namespace import", () => {
      expect(
        run([
          ["api/a/finance.ts", finance],
          [
            "api/a/shared.ts",
            `import { requireUser } from "./finance"
export { requireUser }
export const requireDecider = (req: any, res: any) => requireUser(req, res)`,
          ],
          [
            "api/a/b/route.ts",
            `import * as shared from "../shared"
import { requireDecider } from "../shared"
export async function POST(req: any, res: any) {
  if (!requireDecider(req, res)) return
  const u = shared.requireUser(req, res)
  await shared.requireUser(req, res)
  return requireDecider(req, res)
}`,
          ],
        ])
      ).toEqual([
        "api/a/b/route.ts:4:requireDecider",
        "api/a/b/route.ts:5:requireUser",
      ])
    })
  })
})
