import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { shapeOf } from "../../../lib/contract/shape"
import { DEFAULT_STOREFRONT_CONFIG } from "../../../lib/store-registry"
import { closeRateLimitRedis } from "../../../lib/rate-limit/redis"
import { GET as configGet } from "../../store/ac/storefront-config/route"
import { POST as confirmPost } from "../../store/ac/marketing/consent/confirm/route"
import { RECEIVED } from "../../store/ac/support/shared"
import { confirmFlow } from "../../../workflows/marketing-ops/flows"
import { MarketingOpsError } from "../../../modules/marketing-ops/errors"

/**
 * Store API contract (B135-05): field names and types of each public store
 * route response, compared with contract/store-api.shapes.json. A new,
 * removed or retyped field fails the test; after a deliberate change run
 *   pnpm --filter @autocommerce/backend contract:update
 * and review the JSON diff. A new route file fails the inventory test until
 * it is covered below or listed in NEEDS_FIXTURE with a reason.
 */
jest.mock("../../../workflows/marketing-ops/flows", () => ({
  confirmFlow: jest.fn(),
}))

const FILE = join(__dirname, "store-api.shapes.json")
const UPDATE = process.env.UPDATE_CONTRACT === "1"

const mkRes = () => {
  const res: any = { statusCode: 200, headers: {} as Record<string, string> }
  res.status = (c: number) => ((res.statusCode = c), res)
  res.json = (b: unknown) => ((res.body = b), res)
  res.set = res.setHeader = (k: string, v: string) => (
    (res.headers[k] = v),
    res
  )
  return res
}

const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() }
const SUBJECT = `msub_${"a".repeat(64)}`

async function configCall() {
  const res = mkRes()
  await configGet(
    {
      publishable_key_context: { sales_channel_ids: ["sc_a"] },
      query: {},
      scope: {
        resolve: () => ({
          findEntryByChannel: async () => ({
            store_id: "acstore_a",
            sales_channel_id: "sc_a",
            brand: "A",
            niche: "n",
            status: "active",
            markets: ["nl"],
            languages: ["nl-NL"],
            currencies: ["eur"],
            policy_refs: {},
            storefront_config: DEFAULT_STOREFRONT_CONFIG,
          }),
        }),
      },
    } as any,
    res
  )
  return res
}

async function confirmCall(ok: boolean) {
  ;(confirmFlow as jest.Mock)[ok ? "mockResolvedValue" : "mockRejectedValue"](
    ok
      ? { status: "confirmed", written: true }
      : new MarketingOpsError("invalid_token", 400, "x")
  )
  const res = mkRes()
  await confirmPost(
    {
      body: { store_id: "sc_A", subject_key: SUBJECT, token: "t".repeat(32) },
      scope: { resolve: () => logger },
      headers: {},
      ip: "203.0.113.9",
      socket: { remoteAddress: "203.0.113.9" },
      get: () => undefined,
      publishable_key_context: { sales_channel_ids: ["sc_A"] },
    } as any,
    res
  )
  return res
}

const COVERED = {
  "storefront-config GET 200": async () => (await configCall()).body,
  "consent/confirm POST 200": async () => (await confirmCall(true)).body,
  "consent/confirm POST 400": async () => (await confirmCall(false)).body,
  "support/contact POST 202 (RECEIVED)": async () => RECEIVED,
} as const

/** Routes whose success path needs a large fixture (HTTP specs cover them); listed so a NEW route cannot be forgotten. */
const NEEDS_FIXTURE = [
  "checkout/[cart_id]/start/route.ts",
  "feed/route.ts",
  "marketing/consent/signup/route.ts",
  "orders/[order_ref]/invoices/[invoice_id]/pdf/route.ts",
  "orders/[order_ref]/invoices/route.ts",
  "orders/[order_ref]/status/route.ts",
  "product-redirect/route.ts",
  "self-service/cancel-request/route.ts",
  "self-service/order-lines/route.ts",
  "self-service/privacy-request/route.ts",
  "self-service/return-request/route.ts",
  "self-service/withdrawal-request/route.ts",
]
const COVERED_ROUTES = [
  "storefront-config/route.ts",
  "marketing/consent/confirm/route.ts",
  "support/contact/route.ts",
]

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) routeFiles(p, out)
    else if (n === "route.ts") out.push(p)
  }
  return out
}

describe("store API contract", () => {
  afterAll(async () => closeRateLimitRedis())

  it("every store route is covered or listed as needing a fixture", () => {
    const base = join(__dirname, "../../store/ac")
    const found = routeFiles(base)
      .map((p) => relative(base, p).split("\\").join("/"))
      .sort()
    expect(found).toEqual([...COVERED_ROUTES, ...NEEDS_FIXTURE].sort())
  })

  it("response shapes match the snapshot (no new, removed or retyped fields)", async () => {
    const actual: Record<string, unknown> = {}
    for (const [name, run] of Object.entries(COVERED))
      actual[name] = shapeOf(await run())
    if (UPDATE) {
      writeFileSync(FILE, JSON.stringify(actual, null, 2) + "\n")
      return
    }
    expect(actual).toEqual(JSON.parse(readFileSync(FILE, "utf8")))
  })

  it("the storefront config shape holds no internal store fields", async () => {
    const body = (await configCall()).body
    const json = JSON.stringify(shapeOf(body))
    for (const leak of ["niche", "policy_refs", "sales_channel_id"])
      expect(json).not.toContain(`"${leak}"`)
  })
})
