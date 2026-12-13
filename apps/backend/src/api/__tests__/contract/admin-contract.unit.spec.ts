import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { shapeOf } from "../../../lib/contract/shape"
import { FINANCE_LEDGER_MODULE } from "../../../modules/finance-ledger"
import { LIFECYCLE_MODULE } from "../../../modules/lifecycle"
import { OPS_EXCEPTION_MODULE } from "../../../modules/ops-exception"
import { SUPPORT_MODULE } from "../../../modules/support"
import { GET as approvalsGet } from "../../admin/ac/approvals/route"
import { GET as exceptionsGet } from "../../admin/ac/exceptions/route"
import { GET as entriesGet } from "../../admin/ac/finance/entries/route"
import { GET as runGet } from "../../admin/ac/finance/reconciliations/[id]/route"
import { GET as casesGet } from "../../admin/ac/support/cases/route"
import { GET as queueGet } from "../../admin/ac/support/queue/route"
import { errorShapeProblems } from "./error-shape"

/**
 * Admin API contract (B147-05a): field names and types of the response
 * envelopes of the owner screens (exceptions, approvals, support, finance),
 * compared with admin-api.shapes.json. Rows come from fake services, so the
 * snapshot guards the envelope and the row fields the fakes carry (kept to
 * the fields the admin screens read); a renamed or retyped envelope field
 * fails. After a deliberate change:
 *   UPDATE_CONTRACT=1 pnpm exec jest src/api/__tests__/contract/admin-contract
 * and review the JSON diff.
 */
const FILE = join(__dirname, "admin-api.shapes.json")
const UPDATE = process.env.UPDATE_CONTRACT === "1"
// Rows as the JSON client sees them: dates are ISO strings.
const D = "2026-12-01T10:00:00.000Z"

const mkRes = () => {
  const res: any = { statusCode: 200 }
  res.status = (c: number) => ((res.statusCode = c), res)
  res.json = (b: unknown) => ((res.body = b), res)
  return res
}
const mods: Record<string, unknown> = {
  [OPS_EXCEPTION_MODULE]: {
    list: async () => ({
      exceptions: [
        {
          id: "exc_1",
          store_id: "sc_1",
          kind: "reconciliation_discrepancy",
          severity: "high",
          status: "open",
          order_id: "order_1",
          created_at: D,
          updated_at: D,
        },
      ],
      count: 1,
    }),
  },
  [LIFECYCLE_MODULE]: {
    listApprovals: async () => ({
      approvals: [
        {
          id: "appr_1",
          store_id: "sc_1",
          subject_type: "order",
          subject_id: "order_1",
          decision: "pending",
          expires_at: D,
          created_at: D,
        },
      ],
      count: 1,
    }),
  },
  [FINANCE_LEDGER_MODULE]: {
    listEntries: async () => ({
      entries: [
        {
          id: "fle_1",
          store_id: "sc_1",
          kind: "sale",
          status: "confirmed",
          amount_minor: 1000,
          currency: "eur",
          created_at: D,
        },
      ],
      count: 1,
    }),
    orderTotals: async () => ({}),
    getRun: async () => ({
      id: "rec_1",
      store_id: "sc_1",
      rule_version: "recon-v1",
      discrepancies: [{ kind: "amount_mismatch", order_id: "order_1" }],
    }),
  },
  [SUPPORT_MODULE]: {
    listCases: async () => ({
      cases: [
        {
          id: "case_1",
          store_id: "sc_1",
          status: "open",
          priority: "normal",
          category: "other",
          language: "nl",
          created_at: D,
        },
      ],
      count: 1,
    }),
    escalatedQueue: async () => ({
      count: 1,
      awaiting_classification: 0,
      cases: [
        {
          id: "case_1",
          store_id: "sc_1",
          status: "open",
          priority: "high",
          category: "other",
          language: "nl",
          channel: "email",
          market: "nl",
          escalation_reasons: ["refund"],
          signals: [],
          identity_state: "unverified",
          assigned_to: null,
          created_at: new Date(D),
          updated_at: new Date(D),
          inbound_text: "hello",
        },
      ],
    }),
  },
  sales_channel: { listSalesChannels: async () => [{ id: "sc_1" }] },
}
const scope = { resolve: (k: string) => mods[k] }
const req = (over: Record<string, unknown> = {}) =>
  ({
    scope,
    query: { store_id: "sc_1" },
    params: {},
    body: {},
    get: (h: string) => (h === "x-ac-store-id" ? "sc_1" : undefined),
    auth_context: { actor_type: "user", actor_id: "user_1" },
    ...over,
  }) as any

const COVERED = {
  "exceptions GET 200": (r: any) => exceptionsGet(req(), r),
  "exceptions GET 400 (no store)": (r: any) =>
    exceptionsGet(req({ query: {} }), r),
  "approvals GET 200": (r: any) => approvalsGet(req(), r),
  "support cases GET 200": (r: any) => casesGet(req({ query: {} }), r),
  "support queue GET 200": (r: any) => queueGet(req({ query: {} }), r),
  "support queue GET 400 (no store header)": (r: any) =>
    queueGet(req({ query: {}, get: () => undefined }), r),
  "finance entries GET 200": (r: any) => entriesGet(req(), r),
  "finance reconciliation run GET 200": (r: any) =>
    runGet(req({ params: { id: "rec_1" } }), r),
  "finance reconciliation run GET 404 (bad id)": (r: any) =>
    runGet(req({ params: { id: "x y" } }), r),
} as const

async function run(name: keyof typeof COVERED) {
  const r = mkRes()
  await COVERED[name](r)
  return r
}

describe("admin API contract (owner screens)", () => {
  it("response shapes match the snapshot", async () => {
    const actual: Record<string, unknown> = {}
    for (const n of Object.keys(COVERED) as (keyof typeof COVERED)[]) {
      const r = await run(n)
      actual[n] = {
        status: r.statusCode,
        body: shapeOf(JSON.parse(JSON.stringify(r.body))),
      }
    }
    if (UPDATE) {
      writeFileSync(FILE, JSON.stringify(actual, null, 2) + "\n")
      return
    }
    expect(actual).toEqual(JSON.parse(readFileSync(FILE, "utf8")))
  })

  it("every error answer is {code, message} only", async () => {
    for (const n of Object.keys(COVERED) as (keyof typeof COVERED)[]) {
      const r = await run(n)
      if (r.statusCode >= 400)
        expect([n, errorShapeProblems(r.body)]).toEqual([n, []])
    }
  })

  it("the support hand-off queue never returns the full customer text", async () => {
    const r = await run("support queue GET 200")
    expect(JSON.stringify(shapeOf(r.body))).not.toContain('"inbound_text"')
  })
})
