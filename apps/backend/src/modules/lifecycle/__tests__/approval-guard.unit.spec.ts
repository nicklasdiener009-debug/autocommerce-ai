import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { POST as decide } from "../../../api/admin/ac/approvals/[id]/decision/route"
import { POST as confirmOwn } from "../../../api/admin/ac/approvals/[id]/confirm/route"

/**
 * Section 4 / brief must 2: no code path except `decideApproval` sets
 * `approved`, and nothing but the admin decision route calls it.
 */

const SRC = join(__dirname, "..", "..", "..")
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory())
      return n === "__tests__" || n === "node_modules" ? [] : files(p)
    return /\.(ts|tsx|js)$/.test(n) ? [p] : []
  })
const rel = (p: string) => relative(SRC, p).split(sep).join("/")
const SOURCES = files(SRC).map((p) => ({
  path: rel(p),
  text: readFileSync(p, "utf8"),
}))

describe("approval control (product-lifecycle.md section 4)", () => {
  it("only the lifecycle service and the admin decision route call decideApproval", () => {
    const users = SOURCES.filter((f) =>
      /\bdecideApproval\s*\(/.test(f.text)
    ).map((f) => f.path)
    expect(users.sort()).toEqual([
      "api/admin/ac/approvals/[id]/decision/route.ts",
      "modules/lifecycle/service.ts",
    ])
  })

  it("only the lifecycle service and the confirm route call confirmOwnApproval (B183-08)", () => {
    const users = SOURCES.filter((f) =>
      /\bconfirmOwnApproval\s*\(/.test(f.text)
    ).map((f) => f.path)
    expect(users.sort()).toEqual([
      "api/admin/ac/approvals/[id]/confirm/route.ts",
      "modules/lifecycle/service.ts",
    ])
  })

  it("no job, subscriber, workflow, script or lib imports the decision path", () => {
    const background = SOURCES.filter((f) =>
      /^(jobs|subscribers|workflows|scripts|lib)\//.test(f.path)
    )
    for (const f of background) {
      expect([f.path, f.text.includes("decideApproval")]).toEqual([
        f.path,
        false,
      ])
      expect([f.path, /approvals\/\[id\]\/decision/.test(f.text)]).toEqual([
        f.path,
        false,
      ])
      expect([f.path, f.text.includes("confirmOwnApproval")]).toEqual([
        f.path,
        false,
      ])
    }
  })

  it("only the lifecycle service writes the approval table", () => {
    const writers = SOURCES.filter((f) =>
      /(insert\s+into|update)\s+"?approval"?\s/i.test(f.text)
    ).map((f) => f.path)
    expect(writers).toEqual(["modules/lifecycle/service.ts"])
  })

  it("the decision route answers 403 for any non-user actor before touching the service", async () => {
    for (const auth of [
      { actor_type: "api-key", actor_id: "apk_1" },
      { actor_type: "customer", actor_id: "cus_1" },
      undefined,
    ]) {
      let status = 0
      let body: any
      const res: any = {
        status: (s: number) => ((status = s), res),
        json: (b: unknown) => ((body = b), res),
      }
      const req: any = {
        auth_context: auth,
        params: { id: "appr_1" },
        body: { decision: "approved" },
        scope: {
          resolve: () => {
            throw new Error("service must not be reached")
          },
        },
      }
      await decide(req, res)
      expect([status, body.code]).toEqual([403, "approval_forbidden"])
      status = 0
      body = undefined
      await confirmOwn(
        { ...req, body: { phrase: "APPROVE LAUNCH", password: "x" } },
        res
      )
      expect([status, body.code]).toEqual([403, "approval_forbidden"])
    }
  })
})
