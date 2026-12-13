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

  it("accepts await, return, .then and awaited Promise.all; ignores sync helpers", () => {
    expect(
      check(`import { requireUser, requireStoreScope, requireSync } from "../shared"
export async function POST(req: any, res: any) {
  const a = await requireUser(req, res)
  await Promise.all([requireStoreScope(req)])
  requireStoreScope(req).then(() => undefined)
  requireSync(req)
  return requireUser(req, res)
}
export const GET = (req: any) => requireStoreScope(req)`)
    ).toEqual([])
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
})
