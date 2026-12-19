import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { GOVERNANCE_PORT_KEY } from "../../src/lib/ops/governance-port"
import { EXCEPTION_PORT_KEY } from "../../src/lib/ops/exception-port"
import type GovernanceModuleService from "../../src/modules/governance/service"
import type CommerceCeoModuleService from "../../src/modules/commerce-ceo/service"

/**
 * Runtime commerce CEO admin API (commerce-operations.md 6.7, 6.8; AG-011-02)
 * against the real governance, exception, support, ledger and supplier order
 * modules: bounded cycles that stop at their limits and under a governance
 * pause, approvals requested as the agent actor and mirrored back, store
 * isolation, admin-user-only writes (API keys 403), labelled reports. All
 * data is synthetic; nothing is sent and no AI is called.
 */

applyTestEnv()
process.env.COMMERCE_CEO_ADMIN_RATE_LIMIT = "1000"
process.env.GOVERNANCE_ADMIN_RATE_LIMIT = "1000"
process.env.AC_ENVIRONMENT = "test"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/commerce-ceo"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let basic: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    let storeA = ""
    let storeB = ""
    const unknownStore = "acstore_http_ceo_unknown"
    const ok = { validateStatus: () => true }
    const q = (store: string) => `store_id=${encodeURIComponent(store)}`
    const get = (p: string, store = storeA, h = admin) =>
      api.get(`${BASE}${p}${p.includes("?") ? "&" : "?"}${q(store)}`, {
        ...ok,
        ...h,
      })
    const post = (p: string, body: unknown = {}, store = storeA, h = admin) =>
      api.post(`${BASE}${p}${p.includes("?") ? "&" : "?"}${q(store)}`, body, {
        ...ok,
        ...h,
      })
    const ceo = () =>
      container.resolve<CommerceCeoModuleService>("commerce_ceo")
    const gov = () =>
      container.resolve<GovernanceModuleService>(GOVERNANCE_PORT_KEY)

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
      const a = await token("commerce-ceo-routes@example.test")
      admin = { headers: a.headers }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "commerce-ceo-routes-test",
        type: "secret",
        created_by: a.user.id,
      })
      basic = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      const g = await token("commerce-ceo-ghost@example.test")
      await container.resolve(Modules.USER).deleteUsers([g.user.id])
      ghost = { headers: g.headers }
      // Until store_profile resolution, a sales channel id stands in as the store key (2.3).
      const [a1, b1] = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([
          { name: "commerce ceo http store a" },
          { name: "commerce ceo http store b" },
        ])
      storeA = a1.id
      storeB = b1.id
    })

    it("lists the code-only agent catalogue with AI off", async () => {
      const r = await api.get(`${BASE}/agents`, { ...ok, ...admin })
      expect(r.status).toBe(200)
      expect(r.data.ai).toBe("off")
      expect(r.data.agents.map((a: { id: string }) => a.id)).toEqual([
        "fulfilment_monitor",
        "finance_monitor",
        "support_triage",
        "ceo_planner",
        "pricing_analyst",
        "marketing_planner",
      ])
      for (const a of r.data.agents) {
        expect(a.ai).toBe("off")
        expect(
          a.allowed_actions.some(
            (x: string) => x.startsWith("governance.") || x === "ai.invoke"
          )
        ).toBe(false)
      }
    })

    it("requires a store scope and a signed-in admin user for every write", async () => {
      expect(
        (await api.get(`${BASE}/decisions`, { ...ok, ...admin })).status
      ).toBe(400)
      const objective = {
        key: "operations",
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      }
      for (const h of [basic, ghost]) {
        expect((await post("/objectives", objective, storeA, h)).status).toBe(
          403
        )
        expect((await post("/cycles", {}, storeA, h)).status).toBe(403)
        expect(
          (await post("/reports", { kind: "daily" }, storeA, h)).status
        ).toBe(403)
        expect(
          (
            await post(
              "/learning/blrn_x/decide",
              { decision: "rejected" },
              storeA,
              h
            )
          ).status
        ).toBe(403)
      }
      expect(
        (await post("/objectives", { key: "Bad", targets: [] })).status
      ).toBe(400)
      expect((await post("/cycles", { max_steps: 0 })).status).toBe(400)
      expect((await post("/reports", { kind: "hourly" })).status).toBe(400)
      expect((await ceo().listCycles(storeA)).count).toBe(0)
    })

    it("reads the business state with freshness labels; missing sources are unknown, not zero", async () => {
      const r = await get("/state")
      expect(r.status).toBe(200)
      const by = Object.fromEntries(
        r.data.state.sources.map((s: any) => [s.source, s])
      )
      expect(by.orders).toMatchObject({
        status: "available",
        label: "actual",
        metrics: { "orders.count_24h": { value: 0, label: "actual" } },
      })
      expect(typeof by.orders.observed_at).toBe("string")
      for (const s of ["supplier_orders", "exceptions", "ledger", "support"])
        expect(by[s].status).toBe("available")
      expect(by.campaigns).toMatchObject({
        status: "available",
        label: "actual",
        metrics: {
          "marketing.active_campaigns": { value: 0, label: "actual" },
        },
      })
      // The other areas of section 40 are in the read model too: each one is
      // either read (actual) or unknown with a reason, never silently zero.
      for (const s of Object.values(by) as any[])
        if (s.status === "unavailable") {
          expect(s.label).toBe("unknown")
          expect(s.metrics).toEqual({})
          expect(typeof s.reason).toBe("string")
        }
      expect(r.data.state.sources).toHaveLength(20)
    })

    it("answers 404 store_not_found for a store that does not exist, on reads and writes (review M1)", async () => {
      const objective = {
        key: "operations",
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      }
      for (const r of [
        await get("/state", unknownStore),
        await get("/decisions", unknownStore),
        await get("/cycles", unknownStore),
        await post("/objectives", objective, unknownStore),
        await post("/cycles", {}, unknownStore),
        await post("/reports", { kind: "daily" }, unknownStore),
      ]) {
        expect(r.status).toBe(404)
        expect(r.data.code).toBe("store_not_found")
      }
      expect(await ceo().storesWithObjectives()).toEqual([])
    })

    it("an advertising pause holds the campaign.draft approval request; the next cycle asks once lifted (review M2)", async () => {
      await seed()
      const pause = { scope: "advertising", reason: "owner_review" }
      expect(
        (
          await api.post("/admin/ac/governance/pauses", pause, {
            ...ok,
            ...admin,
          })
        ).status
      ).toBe(201)
      const r = await post("/cycles", { idempotency_key: "http-ads-0001" })
      expect(r.data.cycle.status).toBe("completed")
      const planner = r.data.cycle.step_log.find(
        (l: any) => l.step === "agent:ceo_planner"
      )
      expect(planner.counts).toMatchObject({
        recorded: 1,
        approvals_requested: 0,
        held_by_pause: 1,
      })
      expect(
        await gov().listApprovals({
          store_id: storeA,
          action: "campaign.draft",
        })
      ).toHaveLength(0)
      const held = (await get("/decisions?agent_id=ceo_planner")).data
        .decisions[0]
      expect(held).toMatchObject({
        execution_status: "recorded",
        approval_id: null,
        policy_version: "governance-policy-v1",
      })
      expect(
        (
          await api.post("/admin/ac/governance/pauses/lift", pause, {
            ...ok,
            ...admin,
          })
        ).status
      ).toBeLessThan(300)
      const r2 = await post("/cycles", { idempotency_key: "http-ads-0002" })
      expect(
        r2.data.cycle.step_log.find((l: any) => l.step === "agent:ceo_planner")
          .counts
      ).toMatchObject({ deduped: 1, approvals_requested: 1 })
      expect(
        (await get(`/decisions/${held.id}`)).data.decision.execution_status
      ).toBe("awaiting_approval")
      expect(
        await gov().listApprovals({
          store_id: storeA,
          action: "campaign.draft",
        })
      ).toHaveLength(1)
    })

    /** The database is restored before every test, so each scenario seeds its own data. */
    async function seed() {
      const o = await post("/objectives", {
        key: "operations",
        targets: [
          { metric: "orders.count_24h", op: "min", value: 3 },
          { metric: "exceptions.high_open_count", op: "max", value: 0 },
        ],
      })
      expect(o.status).toBe(201)
      expect(o.data.objective).toMatchObject({ version: 1, status: "active" })
      await container.resolve<any>(EXCEPTION_PORT_KEY).open({
        kind: "risk_review",
        severity: "high",
        store_id: storeA,
        order_id: null,
        subject_type: "test",
        subject_id: "subject_1",
        dedupe_key: "ceo-http-high-1",
        reason_code: "synthetic_test",
        evidence: {},
        responsible_role: "operations",
        recommended_action: "review",
        retry_eligible: false,
        approval_required: false,
      })
    }

    it("runs bounded cycles: decisions, agent approvals mirrored back, limits, pause, concurrency, isolation", async () => {
      await seed()
      // 1. A cycle records decisions and asks approval as the agent actor.
      const r = await post("/cycles", { idempotency_key: "http-cycle-0001" })
      expect(r.status).toBe(201)
      expect(r.data.cycle).toMatchObject({
        status: "completed",
        steps_done: 6,
        requested_by_type: "admin",
        stop_reason: null,
      })
      const d = await get(`/decisions?cycle_id=${r.data.cycle.id}`)
      expect(d.status).toBe(200)
      const byAgent = Object.fromEntries(
        d.data.decisions.map((x: any) => [x.agent_id, x])
      )
      expect(byAgent.finance_monitor).toMatchObject({
        trigger: "objective_miss:exceptions.high_open_count",
        objective_version: "operations@v1",
        execution_status: "recorded",
        risk: "high",
        expected_impact: { label: "estimated" },
        financial_impact_label: "unknown",
      })
      expect(byAgent.finance_monitor.evidence[0]).toMatchObject({
        metric: "exceptions.high_open_count",
        value: 1,
        label: "actual",
      })
      expect(byAgent.ceo_planner).toMatchObject({
        execution_status: "awaiting_approval",
        recommendation: { kind: "action", action: "campaign.draft" },
      })
      const decisionId = byAgent.ceo_planner.id
      const approvalId = byAgent.ceo_planner.approval_id
      const approval = await gov().getApproval(approvalId, { store_id: storeA })
      expect(approval).toMatchObject({
        action: "campaign.draft",
        actor_type: "agent",
        actor_id: "ceo_planner",
        decision: "pending",
        effect_mode: "simulation",
      })

      // 2. The same key returns the first cycle.
      const again = await post("/cycles", {
        idempotency_key: "http-cycle-0001",
      })
      expect(again.status).toBe(200)
      expect(again.data.cycle.id).toBe(r.data.cycle.id)

      // 3. The admin's approval is mirrored; open decisions are not repeated.
      const decided = await api.post(
        `/admin/ac/governance/approvals/${approvalId}/decide`,
        {
          decision: "approved",
          reason_code: "evidence_reviewed",
          store_id: storeA,
        },
        { ...ok, ...admin }
      )
      expect(decided.status).toBe(200)
      const r2 = await post("/cycles", { idempotency_key: "http-cycle-0002" })
      expect(r2.data.cycle.status).toBe("completed")
      const sync = r2.data.cycle.step_log.find(
        (l: any) => l.step === "sync_approvals"
      )
      expect(sync.counts).toMatchObject({ checked: 1, changed: 1, failed: 0 })
      expect(
        (await get(`/decisions/${decisionId}`)).data.decision.execution_status
      ).toBe("approved")
      expect(
        (await get(`/decisions?cycle_id=${r2.data.cycle.id}`)).data.count
      ).toBe(0)

      // 4. A cycle stops at its step limit.
      const r3 = await post("/cycles", {
        idempotency_key: "http-cycle-0003",
        max_steps: 2,
      })
      expect(r3.data.cycle).toMatchObject({
        status: "limit_reached",
        stop_reason: "max_steps",
        steps_done: 2,
      })

      // 5. A governance store pause stops the cycle before any step; lifting it lets cycles run.
      const pause = { scope: "store", target: storeA, reason: "owner_review" }
      expect(
        (
          await api.post("/admin/ac/governance/pauses", pause, {
            ...ok,
            ...admin,
          })
        ).status
      ).toBe(201)
      const r4 = await post("/cycles", { idempotency_key: "http-cycle-0004" })
      expect(r4.data.cycle).toMatchObject({
        status: "paused",
        stop_reason: "paused",
        steps_done: 0,
      })
      expect(
        (
          await api.post("/admin/ac/governance/pauses/lift", pause, {
            ...ok,
            ...admin,
          })
        ).status
      ).toBeLessThan(300)
      const r5 = await post("/cycles", { idempotency_key: "http-cycle-0005" })
      expect(r5.data.cycle.status).toBe("completed")

      // 6. One running cycle per store.
      const held = await ceo().claimCycle(
        {
          store_id: storeA,
          kind: "manual",
          idempotency_key: "held-by-test",
          max_steps: 10,
          max_runtime_ms: 60_000,
        },
        { type: "system", id: "http_spec" }
      )
      const busy = await post("/cycles", { idempotency_key: "http-cycle-0006" })
      expect(busy.status).toBe(409)
      expect(busy.data.code).toBe("cycle_running")
      await ceo().finishCycle(held.cycle.id, storeA, {
        status: "completed",
        stop_reason: null,
        steps_done: 0,
        log: [],
      })

      // 7. Store A's records are invisible from store B.
      expect((await get(`/decisions/${decisionId}`, storeB)).status).toBe(404)
      expect((await get("/decisions", storeB)).data.count).toBe(0)
      const cycles = await get("/cycles")
      expect(cycles.data.count).toBe(6)
      expect((await get(`/cycles/${r.data.cycle.id}`)).status).toBe(200)
      expect((await get(`/cycles/${r.data.cycle.id}`, storeB)).status).toBe(404)
      expect((await get("/cycles", storeB)).data.count).toBe(0)
      expect((await get("/objectives", storeB)).data.objectives).toEqual([])
      expect(
        (await get("/objectives?history=true")).data.objectives
      ).toHaveLength(1)
    })

    it("generates labelled reports on request; records only", async () => {
      await seed()
      expect(
        (await post("/cycles", { idempotency_key: "http-report-cycle" })).status
      ).toBe(201)
      const r = await post("/reports", { kind: "daily" })
      expect(r.status).toBe(201)
      const body = r.data.report.body
      expect(body.kind).toBe("daily")
      expect(body.areas).toHaveLength(19)
      expect(
        body.state.sources.find((s: any) => s.source === "campaigns").label
      ).toBe("actual")
      expect(body.decisions.total).toBe(2)
      expect(body.cycles).toMatchObject({
        total: 1,
        by_status: { completed: 1 },
      })
      for (const row of body.actual_vs_estimated) {
        expect(row.estimated.label).toBe("estimated")
        expect(row.actual.label).toBe("pending")
      }
      const weekly = await post("/reports", {
        kind: "weekly",
        at: "2026-12-11T10:00:00Z",
      })
      expect(weekly.data.report.period_start).toBe("2026-12-07T00:00:00.000Z")
      const list = await get("/reports")
      expect(list.data.count).toBe(2)
      expect(list.data.reports[0].body).toBeUndefined()
      expect(
        (await get(`/reports/${r.data.report.id}`)).data.report.body.kind
      ).toBe("daily")
      expect((await get(`/reports/${r.data.report.id}`, storeB)).status).toBe(
        404
      )
    })

    it("lists learning records; deciding needs an open proposal", async () => {
      const l = await get("/learning")
      expect(l.status).toBe(200)
      expect(l.data.count).toBe(0)
      const r = await post("/learning/blrn_missing/decide", {
        decision: "accepted",
        decision_ref: "D-061",
      })
      expect(r.status).toBe(404)
      expect(
        (
          await post("/learning/blrn_missing/decide", {
            decision: "accepted",
            decision_ref: "x",
          })
        ).status
      ).toBe(400)
    })
  },
})
