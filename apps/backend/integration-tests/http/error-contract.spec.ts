import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { errorContractProblems } from "./helpers/error-contract"

/**
 * B169-06: every custom store and admin route (found on disk) answers its
 * error cases in one JSON shape with a stable code and no leak. Each route is
 * called with no credentials, with an admin key and an empty body, with a
 * broken JSON body and with hostile path ids. Checks the answers with
 * helpers/error-contract.ts.
 */

applyTestEnv()
process.env.STORES_ADMIN_RATE_LIMIT = "100000"
jest.setTimeout(900 * 1000)

const API_DIR = join(__dirname, "../../src/api")
const METHOD =
  /^export\s+(?:const|async\s+function|function)\s+(GET|POST|PUT|PATCH|DELETE)\b/gm

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return routeFiles(p)
    return name === "route.ts" ? [p] : []
  })
}

function routes(area: string, id: string) {
  return routeFiles(join(API_DIR, area)).flatMap((file) => {
    const source = readFileSync(file, "utf8")
    const rel = relative(API_DIR, file).split(sep).slice(0, -1).join("/")
    const path = `/${rel}`.replace(/\[[^\]]+\]/g, id)
    return [...source.matchAll(METHOD)].map((m) => ({
      method: m[1],
      path,
    }))
  })
}

const HOSTILE_IDS = ["x'--", "%00", "a".repeat(300), "..%2f..%2fetc"]

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let basic: Record<string, string>
    let storeKey = ""
    const ok = { validateStatus: () => true }

    beforeEach(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: `contract-${Date.now()}@example.test` })
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "error-contract",
        type: "secret",
        created_by: user.id,
      })
      basic = {
        authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
      }
      const pub = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "error-contract-store",
        type: "publishable",
        created_by: user.id,
      })
      storeKey = (pub as any).token
      void seed
    })

    async function sweep(
      area: string,
      headers: Record<string, string>,
      bodies: unknown[]
    ) {
      const problems: string[] = []
      for (const id of ["authz_x", ...HOSTILE_IDS]) {
        for (const r of routes(area, encodeURIComponent(id))) {
          for (const body of bodies) {
            const res = await api.request({
              method: r.method,
              url: r.path,
              data: r.method === "GET" ? undefined : body,
              headers: {
                ...headers,
                ...(typeof body === "string"
                  ? { "content-type": "application/json" }
                  : {}),
              },
              transformRequest:
                typeof body === "string" ? [(d: unknown) => d] : undefined,
              ...ok,
            })
            if (res.status >= 400) {
              problems.push(
                ...errorContractProblems(`${r.method} ${r.path}`, res)
              )
            }
            if (res.status >= 500) {
              problems.push(`${r.method} ${r.path}: ${res.status} server error`)
            }
          }
        }
      }
      return [...new Set(problems)]
    }

    it("admin routes: no credentials, empty body, broken JSON", async () => {
      expect(await sweep("admin/ac", {}, [{}])).toEqual([])
      expect(await sweep("admin/ac", basic, [{}, "{not json"])).toEqual([])
    })

    it("store routes: empty body, broken JSON, hostile ids", async () => {
      expect(
        await sweep("store/ac", { "x-publishable-api-key": storeKey }, [
          {},
          "{not json",
        ])
      ).toEqual([])
    })

    it("unknown routes and methods answer the same shape", async () => {
      const problems: string[] = []
      for (const [m, u] of [
        ["GET", "/store/ac/nope"],
        ["GET", "/admin/ac/nope"],
        ["DELETE", "/store/products"],
        ["GET", "/hooks/payment/nope"],
      ]) {
        const res = await api.request({
          method: m,
          url: u,
          headers: { "x-publishable-api-key": storeKey },
          ...ok,
        })
        problems.push(...errorContractProblems(`${m} ${u}`, res))
      }
      expect(problems).toEqual([])
    })
  },
})
