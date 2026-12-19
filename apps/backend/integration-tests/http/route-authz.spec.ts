import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { GOVERNANCE_PORT_KEY } from "../../src/lib/ops/governance-port"
import type GovernanceModuleService from "../../src/modules/governance/service"

/**
 * Route authorization sweep (AG-015-08, commerce-operations.md 2.1, 2.2).
 * Every custom route is found on disk, so a new route is covered without
 * editing this file:
 * - every /admin/ac route answers 401 without credentials;
 * - every route that records a person's decision (its handler calls a
 *   `requireUser` helper or the exceptions `decide`) answers 403 to a secret
 *   API key and to the token of a user that no longer exists; a validation
 *   run (`requireRunner`) may be started by a key, so only its deleted-user
 *   branch is checked;
 * - every other mutating route that records who acted (`refuseDeletedUser`)
 *   answers 403 to a deleted user;
 * - every mutating admin route is one of those, or on NOT_SWEPT with a
 *   reason, so a route that loses its guard fails here (IR-W2-45 M1);
 * - every admin route answers 403 to a deleted user, and every decision
 *   route 403 to an API key, before it reads scope, query or body
 *   (AG-015-27: the actor is resolved first);
 * - every marketing and privacy-request mutating route answers 400
 *   store_scope_required without the `x-ac-store-id` header (AG-015-27);
 * - every /store/ac route answers Medusa's publishable-key error without a
 *   key.
 * - every governance by-id route (AG-015-08b, contract 12) answers 400
 *   store_required without a store scope and 404 for another store's record.
 * - so does every launch package, publication event and measurement report
 *   by-id route (AG-015-08c), and publish, unpublish and rollback, which
 *   name theirs in the body (AG-015-08e).
 * Further store isolation is tested per area in finance-exceptions,
 * governance, supplier-orders and support specs.
 */

applyTestEnv()
for (const name of [
  "CATALOGUE_IMPORT_RATE_LIMIT",
  "FINANCE_ADMIN_RATE_LIMIT",
  "EXCEPTIONS_ADMIN_RATE_LIMIT",
  "GOVERNANCE_ADMIN_RATE_LIMIT",
  "SUPPORT_ADMIN_RATE_LIMIT",
  "SUPPLIER_ORDERS_ADMIN_RATE_LIMIT",
  "SUPPLIER_ADMIN_RATE_LIMIT",
  "LIFECYCLE_ADMIN_RATE_LIMIT",
  "RESEARCH_ADMIN_RATE_LIMIT",
  "VALIDATION_ADMIN_RATE_LIMIT",
  "STORES_ADMIN_RATE_LIMIT",
  "LAUNCH_ADMIN_RATE_LIMIT",
  "MONITORING_ADMIN_RATE_LIMIT",
  "MEASUREMENT_ADMIN_RATE_LIMIT",
  "MARKETING_ADMIN_RATE_LIMIT",
]) {
  process.env[name] = "10000"
}
process.env.AC_ENVIRONMENT = "test"
jest.setTimeout(300 * 1000)

type Route = { method: string; path: string; source: string; file: string }

const API_DIR = join(__dirname, "../../src/api")
const METHOD =
  /^export\s+(?:const|async\s+function|function)\s+(GET|POST|PUT|PATCH|DELETE)\b/gm
/** A handler that records a person's decision (contract 2.1). */
// marketing routes pass `user: true` to their shared `run` (AG-015-27)
const DECISION =
  /\brequireUser\(|\brequireRunner\(|\bdecide\(req, res|approval_forbidden|run\(\s*req,\s*res,\s*\{\s*user: true/
/** A handler that accepts an API key but refuses a deleted user. */
// research routes keep their stricter requireActiveActor (AG-005-F4): same 403 for a deleted user
const LIVE_ACTOR = /\b(refuseDeletedUser|requireActiveActor)\(/
/**
 * Mutating admin routes outside both sweeps, each with its reason. Medusa
 * authenticates them (401 sweep); they are open to secret API keys (agents
 * and jobs) and record no person's decision.
 */
const NOT_SWEPT: Record<string, string> = {
  "POST /admin/ac/catalogue-import":
    "agent import; preview by default, apply only writes drafts",
  "POST /admin/ac/suppliers": "supplier registration by an agent or operator",
  "POST /admin/ac/suppliers/authz_x":
    "supplier config edit; status changes go through /status (user only)",
  "POST /admin/ac/suppliers/authz_x/sync": "starts a sync run (a job)",
  "POST /admin/ac/suppliers/authz_x/validate":
    "connection check, writes nothing",
  "POST /admin/ac/support/knowledge":
    "a draft version only; approval needs a user (decide routes)",
  // Marketing (AG-013-02, AG-015-27): drafts, mock-adapter work and steps that
  // stop spend; every approval, budget, activation, resume and consent
  // decision is a `user: true` route. All are store scoped (swept below).
  "POST /admin/ac/marketing/plans": "draft plan; approve needs a user",
  "POST /admin/ac/marketing/plans/authz_x/experiments":
    "an experiment design, stored as a proposal only",
  "POST /admin/ac/marketing/plans/authz_x/recommendations":
    "computes and stores proposals; nothing executes",
  "POST /admin/ac/marketing/creatives":
    "draft creative with its claim check; approve and reject need a user",
  "POST /admin/ac/marketing/campaigns":
    "draft campaign on a mock adapter; approve and activate need a user",
  "POST /admin/ac/marketing/campaigns/authz_x/audience":
    "audience after the consent and suppression check; nothing is sent",
  "POST /admin/ac/marketing/campaigns/authz_x/claims":
    "a simulated provider's order claim, untrusted until verified",
  "POST /admin/ac/marketing/campaigns/authz_x/submit":
    "moves a draft to review; review and approve need a user",
  "POST /admin/ac/marketing/campaigns/authz_x/schedule":
    "schedules an approved campaign; activation (spend) needs a user",
  "POST /admin/ac/marketing/campaigns/authz_x/pause":
    "stops spend; an agent may always pause, resume needs a user",
  "POST /admin/ac/marketing/campaigns/authz_x/cancel":
    "stops a campaign for good, no spend; agents may stop spend",
  "POST /admin/ac/marketing/campaigns/authz_x/sync":
    "pulls mock-adapter metrics (a job), writes no decision",
  "POST /admin/ac/marketing/campaigns/authz_x/reconcile":
    "compares spend with the adapter (a job); resolving needs a user",
  "POST /admin/ac/marketing/consent/unsubscribe":
    "withdraws consent: an agent must be able to honour an opt-out at once",
  "POST /admin/ac/marketing/consent/status":
    "reads one subject's consent state (POST keeps the address out of URLs)",
  "POST /admin/ac/marketing/suppressions":
    "adds a suppression (sends less, never more); agents may suppress",
  // Store registry (INT-W2-B): the report only reads (POST keeps the list of
  // stores in the body). Localisation now calls refuseDeletedUser, so the
  // live-actor sweep covers it.
  "POST /admin/ac/store-registry/report":
    "read-only cross-store figures; POST only keeps the store list in the body",
  // Privacy requests (AG-010-02): start, export, complete, reject and verify
  // are user decisions; this one records a request and decides nothing.
  "POST /admin/ac/privacy-requests":
    "records a request received by e-mail or letter (opens a support case)",
}
/** Route groups whose store scope comes from the `x-ac-store-id` header. */
const HEADER_SCOPED = /^\/admin\/ac\/(marketing|privacy-requests)(?:\/|$)/

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return routeFiles(p)
    return name === "route.ts" ? [p] : []
  })
}

function routes(area: "admin/ac" | "store/ac"): Route[] {
  return routeFiles(join(API_DIR, area)).flatMap((file) => {
    const source = readFileSync(file, "utf8")
    const rel = relative(API_DIR, file).split(sep).slice(0, -1).join("/")
    const path = `/${rel}`.replace(/\[[^\]]+\]/g, "authz_x")
    return [...source.matchAll(METHOD)].map((m) => ({
      method: m[1],
      path,
      source,
      file: relative(API_DIR, file),
    }))
  })
}

const ADMIN = routes("admin/ac")
const STORE = routes("store/ac")
const MUTATING = ADMIN.filter((r) => r.method !== "GET")
const DECISIONS = MUTATING.filter((r) => DECISION.test(r.source))
const LIVE_ACTORS = MUTATING.filter(
  (r) => !DECISION.test(r.source) && LIVE_ACTOR.test(r.source)
)
/** Governance routes that address one record by id (`[id]` in the path). */
const GOVERNANCE_BY_ID = routeFiles(join(API_DIR, "admin/ac/governance"))
  .filter((f) => f.includes("[id]"))
  .flatMap((file) => {
    const source = readFileSync(file, "utf8")
    const rel = relative(API_DIR, file).split(sep).slice(0, -1).join("/")
    return [...source.matchAll(METHOD)].map((m) => ({
      method: m[1],
      template: `/${rel}`,
    }))
  })
/** A valid body per by-id POST route, so only the store scope is missing. */
const BY_ID_BODY: Record<string, Record<string, unknown>> = {
  decide: { decision: "rejected", reason_code: "outside_policy" },
  cancel: {},
  resolve: { state: "released" },
  "self-confirm": { password: "not-the-password" },
  "confirm-change": { phrase: "CHANGE GOVERNANCE", password: "x" },
}
/** Launch and measurement routes that address one record by id (AG-015-08c). */
const LAUNCH_BY_ID = ["admin/ac/launch", "admin/ac/measurement"]
  .flatMap((d) => routeFiles(join(API_DIR, d)))
  .filter((f) => f.includes("[id]"))
  .flatMap((file) => {
    const source = readFileSync(file, "utf8")
    const rel = relative(API_DIR, file).split(sep).slice(0, -1).join("/")
    return [...source.matchAll(METHOD)].map((m) => ({
      method: m[1],
      template: `/${rel}`,
    }))
  })
/** A valid body per launch by-id POST route, so only the store scope is missing. */
const LAUNCH_BODY: Record<string, Record<string, unknown>> = {
  approvals: { subject_type: "launch" },
  accept: { approval_id: "appr_authz" },
}
const label = (r: Route) => `${r.method} ${r.path}`

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let basic: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const call = (r: Route, headers: Record<string, string> = {}) =>
      api.request({
        method: r.method,
        url: r.path,
        data: r.method === "GET" ? undefined : {},
        headers,
        ...ok,
      })

    async function token(email: string) {
      const user = await container.resolve(Modules.USER).createUsers({ email })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [{ provider: "emailpass", entity_id: email }],
          app_metadata: { user_id: user.id },
        })
      const jwt = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      return { user, headers: { authorization: `Bearer ${jwt}` } }
    }

    beforeAll(async () => {
      container = getContainer()
    })

    beforeEach(async () => {
      // The runner restores the database before each test: seed per test.
      const a = await token(`authz-${Date.now()}@example.test`)
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "route-authz-test",
        type: "secret",
        created_by: a.user.id,
      })
      basic = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      const g = await token(`authz-ghost-${Date.now()}@example.test`)
      await container.resolve(Modules.USER).deleteUsers([g.user.id])
      ghost = g
    })

    it("finds the custom routes on disk", () => {
      expect(ADMIN.length).toBeGreaterThan(90)
      expect(STORE.length).toBeGreaterThanOrEqual(2)
      expect(DECISIONS.length).toBeGreaterThan(30)
    })

    it("every mutating admin route is swept or listed with a reason", () => {
      const swept = new Set([...DECISIONS, ...LIVE_ACTORS].map(label))
      const unguarded = MUTATING.map(label).filter(
        (l) => !swept.has(l) && !(l in NOT_SWEPT)
      )
      expect(unguarded).toEqual([])
      const all = new Set(MUTATING.map(label))
      const stale = Object.keys(NOT_SWEPT).filter(
        (l) => !all.has(l) || swept.has(l)
      )
      expect(stale).toEqual([])
    })

    it("every admin route answers 401 without credentials", async () => {
      const wrong: string[] = []
      for (const r of ADMIN) {
        const res = await call(r)
        if (res.status !== 401) wrong.push(`${label(r)} -> ${res.status}`)
      }
      expect(wrong).toEqual([])
    })

    it("every admin route answers 401 to a bearer token with a bad signature", async () => {
      const forged = generateJwtToken(
        { actor_id: "user_forged", actor_type: "user", auth_identity_id: "x" },
        { secret: "not-the-server-secret", expiresIn: "1d" }
      )
      const wrong: string[] = []
      for (const r of ADMIN) {
        const res = await call(r, { authorization: `Bearer ${forged}` })
        if (res.status !== 401) wrong.push(`${label(r)} -> ${res.status}`)
      }
      expect(wrong).toEqual([])
    })

    it("every decision route answers 403 to a secret API key and to a deleted user", async () => {
      const wrong: string[] = []
      for (const r of DECISIONS) {
        // A validation run may be started by an API key (requireRunner); only
        // its user branch is checked, below.
        const keyAllowed = /\brequireRunner\(/.test(r.source)
        if (!keyAllowed) {
          const k = await call(r, basic.headers)
          if (k.status !== 403) wrong.push(`api key ${label(r)} -> ${k.status}`)
        }
        const g = await call(r, ghost.headers)
        if (g.status !== 403) wrong.push(`ghost ${label(r)} -> ${g.status}`)
      }
      expect(wrong).toEqual([])
    })

    it("every route that records who acted refuses a deleted user", async () => {
      expect(LIVE_ACTORS.length).toBeGreaterThanOrEqual(11)
      const wrong: string[] = []
      for (const r of LIVE_ACTORS) {
        const g = await call(r, ghost.headers)
        if (g.status !== 403) wrong.push(`ghost ${label(r)} -> ${g.status}`)
      }
      expect(wrong).toEqual([])
    })

    it("every admin route answers 403 to a deleted user before it reads scope or body", async () => {
      // liveAdminActor (AG-015-27) runs before every /admin/ac handler.
      const wrong: string[] = []
      for (const r of ADMIN) {
        const g = await call(r, ghost.headers)
        if (g.status !== 403) wrong.push(`ghost ${label(r)} -> ${g.status}`)
      }
      expect(wrong).toEqual([])
    })

    it("marketing submit, schedule, cancel and claims accept a secret API key; review and approvals do not", async () => {
      const byPath = (p: string) => MUTATING.find((r) => r.path.endsWith(p))!
      for (const p of ["/submit", "/schedule", "/cancel", "/claims"]) {
        const r = byPath(`/campaigns/authz_x${p}`)
        expect(DECISION.test(r.source)).toBe(false)
        const k = await call(r, basic.headers)
        // past the actor check: only the missing store scope stops it
        expect([p, k.status, k.data?.code]).toEqual([
          p,
          400,
          "store_scope_required",
        ])
      }
      for (const p of ["/review", "/approve", "/activate", "/resume"]) {
        const r = byPath(`/campaigns/authz_x${p}`)
        expect(DECISION.test(r.source)).toBe(true)
        expect([p, (await call(r, basic.headers)).status]).toEqual([p, 403])
        expect([p, (await call(r, ghost.headers)).status]).toEqual([p, 403])
      }
    })

    it("every marketing and privacy-request mutating route needs a store scope", async () => {
      const admin = await token(`authz-header-${Date.now()}@example.test`)
      const scoped = MUTATING.filter((r) => HEADER_SCOPED.test(r.path))
      expect(scoped.length).toBeGreaterThanOrEqual(32)
      const wrong: string[] = []
      for (const r of scoped) {
        const u = await call(r, admin.headers)
        if (u.status !== 400 || u.data?.code !== "store_scope_required") {
          wrong.push(`user ${label(r)} -> ${u.status} ${u.data?.code}`)
        }
        // A key-allowed route is scoped for an API key too.
        if (!DECISION.test(r.source)) {
          const k = await call(r, basic.headers)
          if (k.status !== 400 || k.data?.code !== "store_scope_required") {
            wrong.push(`api key ${label(r)} -> ${k.status} ${k.data?.code}`)
          }
        }
      }
      expect(wrong).toEqual([])
    })

    it("every governance by-id route needs a store scope and hides another store's record", async () => {
      const admin = await token(`authz-scope-${Date.now()}@example.test`)
      const gov =
        container.resolve<GovernanceModuleService>(GOVERNANCE_PORT_KEY)
      const approval = await gov.requestApproval(
        {
          action: "return.authorise",
          effect_mode: "live",
          store_id: "store_a",
          resource: { type: "return_request", id: "ret_authz" },
          params: {},
          reason_code: "approval_required",
        },
        { type: "system", id: "route_authz" }
      )
      // B168-04b: a budget raise through the route waits 15 minutes; the
      // record for this sweep comes from the service directly.
      const budget = {
        data: {
          budget: await gov.setBudgetLimit(
            {
              category: "refund",
              period: "month",
              period_start: "2026-01-01T00:00:00.000Z",
              currency: "eur",
              limit_minor: 5000,
              decision_ref: "D-051",
              store_id: "store_a",
            } as never,
            { type: "admin", id: admin.user.id }
          ),
        },
      }
      const key = `authz-scope-${Date.now()}`
      await gov.authorize({
        actor: { type: "system", id: "route_authz" },
        action: "supplier_order.submit",
        store_id: "store_a",
        market: "nl",
        resource: { type: "supplier_order", id: "so_authz" },
        effect_mode: "simulation",
        amount_minor: 10,
        currency: "eur",
        data_observed_at: new Date().toISOString(),
        params: {},
        idempotency_key: key,
      })
      const reservations = (
        await api.get("/admin/ac/governance/reservations", {
          ...ok,
          headers: admin.headers,
        })
      ).data.reservations as { id: string; store_id: string | null }[]
      expect(reservations.length).toBeGreaterThan(0)
      const records: Record<string, { id: string; store_id: string | null }> = {
        approvals: { id: approval.id, store_id: "store_a" },
        budgets: {
          id: budget.data.budget.id,
          store_id: budget.data.budget.store_id,
        },
        reservations: reservations[0],
      }

      expect(GOVERNANCE_BY_ID.length).toBeGreaterThanOrEqual(5)
      const wrong: string[] = []
      for (const r of GOVERNANCE_BY_ID) {
        const area = /governance\/([a-z-]+)\/\[id\]/.exec(r.template)?.[1] ?? ""
        const record = records[area]
        const action = r.template.split("/").pop() ?? ""
        const body = r.method === "GET" ? undefined : BY_ID_BODY[action]
        if (!record || (r.method !== "GET" && !body)) {
          wrong.push(`${r.method} ${r.template}: no test record or body`)
          continue
        }
        const own = record.store_id ?? "global"
        const other = own === "store_b" ? "store_a" : "store_b"
        const url = r.template.replace("[id]", record.id)
        const send = (store?: string) =>
          r.method === "GET"
            ? api.get(store ? `${url}?store_id=${store}` : url, {
                ...ok,
                headers: admin.headers,
              })
            : api.request({
                method: r.method,
                url,
                data: store ? { ...body, store_id: store } : body,
                headers: admin.headers,
                ...ok,
              })
        const missing = await send()
        if (missing.status !== 400 || missing.data.code !== "store_required") {
          wrong.push(
            `no scope ${r.method} ${r.template} -> ${missing.status} ${missing.data.code}`
          )
        }
        const cross = await send(other)
        if (cross.status !== 404) {
          wrong.push(`${other} ${r.method} ${r.template} -> ${cross.status}`)
        }
        if (r.method === "GET") {
          const mine = await send(own)
          if (mine.status !== 200) {
            wrong.push(`${own} ${r.method} ${r.template} -> ${mine.status}`)
          }
        }
      }
      expect(wrong).toEqual([])
    })

    it("every launch and measurement by-id route needs a store scope and hides another store's record", async () => {
      const admin = await token(`authz-launch-${Date.now()}@example.test`)
      const launch = container.resolve<any>("store_launch")
      const hash = "a".repeat(64)
      const pkg = await launch.insertLaunchPackage({
        link_id: "link_authz",
        product_id: "prod_authz",
        store_id: "store_a",
        validation_run_id: "vrun_authz",
        prices: [],
        catalogue_hash: hash,
        readiness: [],
        evidence_hash: hash,
        created_by: admin.user.id,
      })
      const event = await launch.insertPublicationEvent({
        link_id: "link_authz",
        product_id: "prod_authz",
        store_id: "store_a",
        kind: "unpublish",
        approval_id: null,
        before: {},
        intended: {},
        actor_type: "admin",
        actor_id: admin.user.id,
      })
      const report = await container
        .resolve<any>("commerce_analytics")
        .storeReport({
          store_id: "store_a",
          market: "nl",
          period_from: new Date("2026-10-01T00:00:00.000Z"),
          period_to: new Date("2026-10-31T23:59:59.999Z"),
          rule_version: "measurement-v1",
          body: { products: [] },
        })
      const records: Record<string, string> = {
        packages: pkg.id,
        events: event.id,
        reports: report.id,
      }

      expect(LAUNCH_BY_ID.length).toBeGreaterThanOrEqual(5)
      const wrong: string[] = []
      for (const r of LAUNCH_BY_ID) {
        const area = /\/([a-z-]+)\/\[id\]/.exec(r.template)?.[1] ?? ""
        const id = records[area]
        const action = r.template.split("/").pop() ?? ""
        const body = r.method === "GET" ? undefined : LAUNCH_BODY[action]
        if (!id || (r.method !== "GET" && !body)) {
          wrong.push(`${r.method} ${r.template}: no test record or body`)
          continue
        }
        const url = r.template.replace("[id]", id)
        const send = (store?: string) =>
          r.method === "GET"
            ? api.get(store ? `${url}?store_id=${store}` : url, {
                ...ok,
                headers: admin.headers,
              })
            : api.request({
                method: r.method,
                url,
                data: store ? { ...body, store_id: store } : body,
                headers: admin.headers,
                ...ok,
              })
        const missing = await send()
        if (missing.status !== 400 || missing.data.code !== "store_required") {
          wrong.push(
            `no scope ${r.method} ${r.template} -> ${missing.status} ${missing.data.code}`
          )
        }
        const cross = await send("store_b")
        if (cross.status !== 404) {
          wrong.push(`store_b ${r.method} ${r.template} -> ${cross.status}`)
        }
        if (r.method === "GET") {
          const mine = await send("store_a")
          if (mine.status !== 200) {
            wrong.push(`store_a ${r.method} ${r.template} -> ${mine.status}`)
          }
        }
      }
      // Routes that name the record in the body (AG-015-08e).
      const byBody: [string, Record<string, unknown>][] = [
        [
          "/admin/ac/launch/publish",
          { package_id: pkg.id, approval_id: "appr_authz" },
        ],
        ["/admin/ac/launch/rollback", { event_id: event.id }],
      ]
      // Unpublish names the store it acts in: only the scope is checked.
      const unscoped = await api.post(
        "/admin/ac/launch/unpublish",
        { link_id: "link_authz" },
        { ...ok, headers: admin.headers }
      )
      if (unscoped.status !== 400 || unscoped.data.code !== "store_required") {
        wrong.push(
          `no scope POST /admin/ac/launch/unpublish -> ${unscoped.status} ${unscoped.data.code}`
        )
      }
      for (const [url, body] of byBody) {
        const post = (data: Record<string, unknown>) =>
          api.post(url, data, { ...ok, headers: admin.headers })
        const missing = await post(body)
        if (missing.status !== 400 || missing.data.code !== "store_required") {
          wrong.push(
            `no scope POST ${url} -> ${missing.status} ${missing.data.code}`
          )
        }
        const cross = await post({ ...body, store_id: "store_b" })
        if (cross.status !== 404) {
          wrong.push(`store_b POST ${url} -> ${cross.status}`)
        }
      }
      expect(wrong).toEqual([])
    })

    it("every store route refuses a request without a publishable key", async () => {
      const wrong: string[] = []
      for (const r of STORE) {
        const res = await call(r)
        if (
          res.status !== 400 ||
          !/publishable api key/i.test(String(res.data?.message))
        ) {
          wrong.push(`${label(r)} -> ${res.status} ${res.data?.message}`)
        }
      }
      expect(wrong).toEqual([])
    })
  },
})
