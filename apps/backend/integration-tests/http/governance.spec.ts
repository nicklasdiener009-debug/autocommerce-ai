import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import {
  DenyAllGovernance,
  GOVERNANCE_PORT_KEY,
  resolveGovernance,
  type AuthorizeRequest,
} from "../../src/lib/ops/governance-port"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import type GovernanceModuleService from "../../src/modules/governance/service"

/**
 * Governance admin API and container binding (commerce-operations.md 2.1, 6):
 * the module registered under "governance" is what resolveGovernance finds;
 * every decision route needs a signed-in admin user (API keys 403); store
 * scopes isolate approvals.
 */

applyTestEnv()
process.env.GOVERNANCE_ADMIN_RATE_LIMIT = "1000"
process.env.AC_ENVIRONMENT = "test"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/governance"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let basic: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    let userId = ""
    const ok = { validateStatus: () => true }
    const get = (p: string, h = admin) =>
      api.get(`${BASE}${p}`, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...h })
    const svc = () =>
      container.resolve<GovernanceModuleService>(GOVERNANCE_PORT_KEY)
    let n = 0
    const request = (
      over: Partial<AuthorizeRequest> = {}
    ): AuthorizeRequest => ({
      actor: { type: "system", id: "http_spec" },
      action: "price.propose",
      store_id: "store_a",
      market: "nl",
      resource: { type: "product", id: "prod_1" },
      effect_mode: "live",
      params: {},
      idempotency_key: `http-${Date.now()}-${++n}`,
      ...over,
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

    /** B168-04b: the owner has a real emailpass identity for step-up checks. */
    const PASSWORD = "k7#Qm2vL9pXz-owner-step-up"
    async function ownerWithPassword(email: string) {
      const reg = await api.post(
        "/auth/user/emailpass/register",
        { email, password: PASSWORD },
        ok
      )
      expect(reg.status).toBe(200)
      const user = await container.resolve(Modules.USER).createUsers({ email })
      const auth = container.resolve(Modules.AUTH)
      const [pi] = await auth.listProviderIdentities({
        entity_id: email,
        provider: "emailpass",
      })
      await auth.updateAuthIdentities({
        id: pi.auth_identity_id!,
        app_metadata: { user_id: user.id },
      })
      const jwt = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: pi.auth_identity_id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      return { user, headers: { authorization: `Bearer ${jwt}` } }
    }
    const backdate = (id: string, minutes: number) =>
      container
        .resolve(ContainerRegistrationKeys.PG_CONNECTION)
        .raw(
          `update "action_approval" set "created_at" = now() - make_interval(mins => ?) where "id" = ?`,
          [minutes, id]
        )
    const selfConfirmAudit = async (id: string) =>
      (
        await container
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)("admin_audit")
          .where({ method: "SELF_CONFIRM", path_ids: id })
          .select("route", "actor_id")
      )
        .map(
          (r: { route: string; actor_id: string }) => `${r.actor_id}:${r.route}`
        )
        .sort()
    /**
     * Governance changes and budget raises (B168-04b): the request answers
     * 202 with a pending change; it applies only after 15 minutes, with the
     * typed phrase and the password, never in the same click.
     */
    async function critical(
      path: string,
      body: Record<string, unknown>,
      phrase: string
    ) {
      const asked = await post(path, body)
      expect(asked.status).toBe(202)
      expect(asked.data.pending_change).toMatchObject({ phrase })
      const id = asked.data.pending_change.id as string
      const store_id = (body.store_id as string | undefined) ?? "global"
      const url = `/approvals/${id}/confirm-change`
      const noPw = await post(url, { phrase, store_id })
      expect([noPw.status, noPw.data.code]).toEqual([401, "step_up_required"])
      const sameClick = await post(url, {
        phrase,
        store_id,
        password: PASSWORD,
      })
      expect([sameClick.status, sameClick.data.code]).toEqual([
        409,
        "cooling_off_active",
      ])
      await backdate(id, 16)
      const done = await post(url, { phrase, store_id, password: PASSWORD })
      expect(await selfConfirmAudit(id)).toEqual([
        `${userId}:self_confirmed.critical_change.confirmed`,
        `${userId}:self_confirmed.critical_change.step_up`,
      ])
      return done
    }

    beforeAll(async () => {
      container = getContainer()
      const a = await ownerWithPassword("governance-routes@example.test")
      userId = a.user.id
      admin = { headers: a.headers }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "governance-routes-test",
        type: "secret",
        created_by: userId,
      })
      basic = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      const g = await token("governance-ghost@example.test")
      await container.resolve(Modules.USER).deleteUsers([g.user.id])
      ghost = { headers: g.headers }
    })

    describe("container binding", () => {
      it("resolveGovernance finds the governance module, not the deny-all default", async () => {
        const port = resolveGovernance(container)
        expect(port).not.toBe(DenyAllGovernance)
        expect(port).toBe(svc())
        expect(await port.authorize(request())).toMatchObject({
          decision: "allow",
        })
        expect(await port.isPaused({ action: "price.propose" })).toBe(false)
        // simulated supplier order against the seeded simulation budget
        const sim = await port.authorize(
          request({
            action: "supplier_order.submit",
            effect_mode: "simulation",
            amount_minor: 1200,
            currency: "eur",
            data_observed_at: new Date().toISOString(),
            resource: { type: "supplier_order", id: "so_http" },
          })
        )
        expect(sim).toMatchObject({
          decision: "allow",
          reservation_id: expect.stringMatching(/^gbre_/),
        })
        // live external effects are off outside production
        expect(
          await port.authorize(request({ action: "price.apply" }))
        ).toMatchObject({ reasons: ["live_not_enabled"] })
      })
    })

    describe("decision routes refuse API keys and deleted users", () => {
      const routes: [string, unknown][] = [
        ["/evaluate", {}],
        [
          "/approvals/gapr_x/decide",
          { decision: "approved", reason_code: "within_policy" },
        ],
        ["/approvals/gapr_x/cancel", {}],
        ["/budgets", {}],
        ["/autonomy", {}],
        ["/pauses", { scope: "global", reason: "incident" }],
        ["/pauses/lift", { scope: "global", reason: "resolved" }],
        ["/reservations/gbre_x/resolve", { state: "released" }],
      ]
      it.each(routes)(
        "POST %s: 403 for an API key and a deleted user",
        async (path, body) => {
          expect((await post(path, body, basic)).status).toBe(403)
          expect((await post(path, body, ghost)).status).toBe(403)
        }
      )
      it("needs authentication at all", async () => {
        expect((await api.get(`${BASE}/catalogue`, ok)).status).toBe(401)
      })
      it("lets an API key read", async () => {
        for (const p of [
          "/catalogue",
          "/approvals",
          "/budgets",
          "/reservations",
          "/autonomy",
          "/pauses",
        ]) {
          expect([p, (await get(p, basic)).status]).toEqual([p, 200])
        }
      })
    })

    describe("routes", () => {
      it("audit log: store scope required, isolated per store, filtered, paged, redacted", async () => {
        const a = await svc().requestApproval(
          {
            action: "return.authorise",
            effect_mode: "live",
            store_id: "store_audit_a",
            resource: { type: "return_request", id: "ret_audit" },
            params: { note: "jane.doe@example.com" },
            reason_code: "approval_required",
          },
          { type: "system", id: "audit_job" }
        )
        await svc().decideActionApproval(
          a.id,
          { decision: "approved", reason_code: "within_policy" },
          { type: "admin", id: userId },
          { store_id: "store_audit_a" }
        )
        // ledger and store-registry rows join the feed, same scope, no amounts
        await container
          .resolve<{ record(i: unknown): Promise<unknown> }>(
            FINANCE_LEDGER_MODULE
          )
          .record({
            store_id: "store_audit_a",
            order_id: "ord_audit",
            kind: "supplier_cost",
            amount_minor: -987654,
            currency: "eur",
            status: "confirmed",
            source: "medusa",
            source_ref: "audit-ref",
            idempotency_key: `audit-${Date.now()}`,
            occurred_at: new Date().toISOString(),
            recorded_by: "system_test",
          })
        const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
        await pg.raw(
          `insert into "publication_event" ("id","link_id","product_id","store_id","kind","status","before","intended","actor_type","actor_id","created_at","updated_at")
           values ('pubevt_audit','l1','prod_audit','store_audit_a','publish','applied','{}','{}','admin',?,now(),now())`,
          [userId]
        )
        await pg.raw(
          `insert into "store_profile" ("id","sales_channel_id","publishable_key_id","price_list_id","market","currency","locales","storefront_url","publication_enabled","publication_enabled_by","publication_enabled_at","created_at","updated_at")
           values ('store_audit_a','sc_a','pk_a','pl_a','nl','eur','[]','https://a.example.test',true,?,now(),now(),now())`,
          [userId]
        )
        const mixed = (await get("/audit?store_id=store_audit_a&limit=100"))
          .data.entries
        const events = mixed.map((e: { event: string }) => e.event)
        expect(events).toEqual(
          expect.arrayContaining([
            "ledger.supplier_cost",
            "publication.publish.applied",
            "store.publication_enabled",
          ])
        )
        expect(JSON.stringify(mixed)).not.toContain("987654")
        const led = mixed.find(
          (e: { event: string }) => e.event === "ledger.supplier_cost"
        )
        expect([led.actor_type, led.resource]).toEqual([
          "unknown",
          { type: "order", id: "ord_audit" },
        ])
        const otherEvents = (
          await get("/audit?store_id=store_audit_b&limit=100")
        ).data.entries
        expect(otherEvents).toHaveLength(0)
        // no scope: 400; API key and deleted user: 403
        const none = await get("/audit")
        expect([none.status, none.data.code]).toEqual([400, "store_required"])
        expect((await get("/audit?store_id=store_audit_a", basic)).status).toBe(
          403
        )
        expect((await get("/audit?store_id=store_audit_a", ghost)).status).toBe(
          403
        )
        expect((await get("/audit?store_id=store_audit_a&x=1")).status).toBe(
          400
        )
        // store scope: another store sees nothing of store_audit_a
        const own = (await get("/audit?store_id=store_audit_a")).data
        expect(own.entries.map((e: { event: string }) => e.event)).toEqual(
          expect.arrayContaining(["approval.requested", "approval.approved"])
        )
        const other = (await get("/audit?store_id=store_audit_b")).data
        expect(other.entries).toHaveLength(0)
        const globalRows = (await get("/audit?store_id=global")).data.entries
        expect(
          globalRows.some(
            (e: { store_id: string | null }) => e.store_id !== null
          )
        ).toBe(false)
        // filters, paging
        const byActor = (
          await get(`/audit?store_id=store_audit_a&actor_id=${userId}`)
        ).data.entries
        expect(byActor.map((e: { event: string }) => e.event).sort()).toEqual([
          "approval.approved",
          "publication.publish.applied",
          "store.publication_enabled",
        ])
        const byAction = (
          await get("/audit?store_id=store_audit_a&action=return.authorise")
        ).data.entries
        expect(byAction).toHaveLength(2)
        const page1 = (await get("/audit?store_id=store_audit_a&limit=1")).data
        const page2 = (
          await get("/audit?store_id=store_audit_a&limit=1&offset=1")
        ).data
        expect(page1.entries[0].id).not.toBe(page2.entries[0].id)
        const future = (
          await get(
            "/audit?store_id=store_audit_a&from=2999-01-01T00:00:00.000Z"
          )
        ).data.entries
        expect(future).toHaveLength(0)
        expect(
          (
            await get(
              "/audit?store_id=store_audit_a&from=2999-01-01T00:00:00Z&to=2000-01-01T00:00:00Z"
            )
          ).status
        ).toBe(400)
        expect(
          (await get("/audit?store_id=store_audit_a&from=2026-12-01T00:00:00"))
            .status
        ).toBe(400)
        expect(
          (await get("/audit?store_id=store_audit_a&offset=1001")).status
        ).toBe(400)
        // no params or evidence in the list
        expect(JSON.stringify(own)).not.toContain("jane.doe")
        expect(JSON.stringify(own)).not.toContain("params")
      })

      it("serves the catalogue and a write-free dry run", async () => {
        const cat = await get("/catalogue")
        expect(cat.data.actions).toHaveLength(16)
        expect(cat.data.policy_version).toBe("governance-policy-v1")
        const dry = await post("/evaluate", {
          actor: { type: "system", id: "job" },
          action: "supplier_order.cancel",
          store_id: "store_a",
          market: null,
          resource: { type: "supplier_order", id: "so_1" },
          effect_mode: "simulation",
          params: {},
        })
        expect(dry.status).toBe(200)
        expect(dry.data.evaluation).toMatchObject({
          decision: "require_approval",
          level: 3,
        })
        expect((await get("/approvals")).data.approvals).toHaveLength(0)
        expect((await post("/evaluate", { action: "x" })).status).toBe(400)
      })

      it("decides approvals as an admin user, isolated per store", async () => {
        const a = await svc().requestApproval(
          {
            action: "return.authorise",
            effect_mode: "live",
            store_id: "store_a",
            resource: { type: "return_request", id: "ret_1" },
            params: { lines: 1 },
            reason_code: "approval_required",
          },
          { type: "system", id: "returns_job" }
        )
        expect((await get(`/approvals/${a.id}?store_id=store_b`)).status).toBe(
          404
        )
        expect(
          (await get(`/approvals?store_id=store_b`)).data.approvals
        ).toHaveLength(0)
        expect(
          (await get(`/approvals?store_id=store_a&decision=pending`)).data
            .approvals
        ).toHaveLength(1)
        // the admin sees the bound params (redacted copy)
        expect(
          (await get(`/approvals/${a.id}?store_id=store_a`)).data.approval
            .params
        ).toEqual({
          lines: 1,
        })
        expect(
          (
            await post(`/approvals/${a.id}/decide`, {
              decision: "approved",
              reason_code: "within_policy",
              store_id: "store_b",
            })
          ).status
        ).toBe(404)
        expect(
          (
            await post(`/approvals/${a.id}/decide`, {
              decision: "approved",
              reason_code: "nope",
            })
          ).status
        ).toBe(400)
        expect(
          (
            await post(`/approvals/${a.id}/decide`, {
              decision: "maybe",
              reason_code: "within_policy",
            })
          ).status
        ).toBe(400)
        const decided = await post(`/approvals/${a.id}/decide`, {
          decision: "approved",
          reason_code: "within_policy",
          store_id: "store_a",
        })
        expect(decided.status).toBe(200)
        expect(decided.data.approval).toMatchObject({
          decision: "approved",
          decided_by: userId,
        })
        const again = await post(`/approvals/${a.id}/decide`, {
          decision: "rejected",
          reason_code: "outside_policy",
          store_id: "store_a",
        })
        expect([again.status, again.data.code]).toEqual([
          409,
          "approval_already_decided",
        ])
        expect(
          (await get(`/approvals/${a.id}?store_id=store_a`)).data.approval
            .decision
        ).toBe("approved")
        expect((await get(`/approvals/bad%20id`)).status).toBe(404)
        expect(
          (
            await post(`/approvals/gapr_none/decide`, {
              decision: "approved",
              reason_code: "within_policy",
              store_id: "store_a",
            })
          ).status
        ).toBe(404)

        const b = await svc().requestApproval(
          {
            action: "return.authorise",
            effect_mode: "live",
            store_id: null,
            resource: { type: "r", id: "2" },
            params: {},
            reason_code: "approval_required",
          },
          { type: "system", id: "returns_job" }
        )
        expect((await get(`/approvals/${b.id}?store_id=global`)).status).toBe(
          200
        )
        expect(
          (await post(`/approvals/${b.id}/cancel`, { store_id: "global" })).data
            .approval.decision
        ).toBe("cancelled")
      })

      it("refuses self-approval with 403 self_approval_forbidden (SEC-0915-01)", async () => {
        const a = await svc().requestApproval(
          {
            action: "return.authorise",
            effect_mode: "live",
            store_id: "store_a",
            resource: { type: "return_request", id: "ret_self" },
            params: {},
            reason_code: "approval_required",
          },
          { type: "admin", id: userId }
        )
        const self = await post(`/approvals/${a.id}/decide`, {
          decision: "approved",
          reason_code: "within_policy",
          store_id: "store_a",
        })
        expect([self.status, self.data.code]).toEqual([
          403,
          "self_approval_forbidden",
        ])
        expect(
          (await get(`/approvals/${a.id}?store_id=store_a`)).data.approval
            .decision
        ).toBe("pending")
        expect(
          (await post(`/approvals/${a.id}/cancel`, { store_id: "store_a" }))
            .data.approval.decision
        ).toBe("cancelled")
      })

      it("self-confirms the owner's own approval with step-up after the cooling-off (B168-04b)", async () => {
        const a = await svc().requestApproval(
          {
            action: "return.authorise",
            effect_mode: "live",
            store_id: "store_a",
            resource: { type: "return_request", id: "ret_self_confirm" },
            params: {},
            reason_code: "approval_required",
          },
          { type: "admin", id: userId }
        )
        const url = `/approvals/${a.id}/self-confirm`
        const oneClick = await post(`/approvals/${a.id}/decide`, {
          decision: "approved",
          reason_code: "within_policy",
          store_id: "store_a",
        })
        expect([oneClick.status, oneClick.data.code]).toEqual([
          403,
          "self_approval_forbidden",
        ])
        expect((await post(url, { password: PASSWORD }, basic)).status).toBe(
          403
        )
        const noPw = await post(url, { store_id: "store_a" })
        expect([noPw.status, noPw.data.code]).toEqual([401, "step_up_required"])
        const wrong = await post(url, {
          store_id: "store_a",
          password: "not-the-owner-password",
        })
        expect([wrong.status, wrong.data.code]).toEqual([401, "step_up_failed"])
        const early = await post(url, {
          store_id: "store_a",
          password: PASSWORD,
        })
        expect([early.status, early.data.code]).toEqual([
          409,
          "cooling_off_active",
        ])
        // IR-W2-221: each failed step-up is audited (no password stored).
        expect(await selfConfirmAudit(a.id)).toEqual([
          `${userId}:self_confirmed.approval.step_up_failed`,
        ])
        await backdate(a.id, 11)
        const done = await post(url, {
          store_id: "store_a",
          password: PASSWORD,
        })
        expect(done.status).toBe(200)
        expect(done.data.approval).toMatchObject({
          decision: "approved",
          decided_by: userId,
          decision_reason_code: "self_confirmed",
        })
        expect(await selfConfirmAudit(a.id)).toEqual([
          `${userId}:self_confirmed.approval.confirmed`,
          `${userId}:self_confirmed.approval.step_up`,
          `${userId}:self_confirmed.approval.step_up_failed`,
        ])
      })

      it("sets budget limits as versions; the ai limit needs an owner decision", async () => {
        const created = await critical(
          "/budgets",
          {
            category: "refund",
            period: "month",
            period_start: "2026-01-01T00:00:00.000Z",
            currency: "eur",
            limit_minor: 5000,
            decision_ref: "D-051",
            store_id: "store_a",
          },
          "RAISE BUDGET"
        )
        expect(created.status).toBe(201)
        expect(created.data.budget).toMatchObject({
          limit_minor: 5000,
          limit_version: 1,
          store_id: "store_a",
          mode: "real",
        })
        const id = created.data.budget.id
        expect((await get(`/budgets/${id}?store_id=store_b`)).status).toBe(404)
        expect(
          (await get(`/budgets/${id}?store_id=store_a`)).data.budget.limits
        ).toHaveLength(1)
        expect(
          (await get(`/budgets?store_id=store_a`)).data.budgets
        ).toHaveLength(1)
        const ai = await post("/budgets", {
          category: "ai",
          period: "total",
          period_start: "1970-01-01T00:00:00.000Z",
          currency: "eur",
          limit_minor: 1,
        })
        expect([ai.status, ai.data.code]).toEqual([400, "invalid_request"])
        const seeded = (await get("/budgets?category=ai&mode=real")).data
          .budgets
        expect(seeded).toEqual([
          expect.objectContaining({ limit_minor: 0, currency: "eur" }),
        ])
        expect((await get("/reservations?store_id=store_a")).status).toBe(200)
        expect((await get("/budgets?category=nope")).status).toBe(400)
      })

      it("writes autonomy settings with the owner-decision rule", async () => {
        const noRef = await post("/autonomy", {
          action: "price.apply",
          level: 3,
        })
        expect(noRef.status).toBe(400)
        const set = await critical(
          "/autonomy",
          { action: "price.propose", store_id: "store_a", level: 2 },
          "CHANGE GOVERNANCE"
        )
        expect(set.status).toBe(201)
        expect(set.data.setting).toMatchObject({ level: 2, set_by: userId })
        expect(await svc().authorize(request())).toMatchObject({
          reasons: ["recommend_only"],
        })
        expect(
          (await get("/autonomy?action=price.propose")).data.settings
        ).toHaveLength(1)
        expect(
          (
            await critical(
              "/autonomy",
              { action: "price.propose", store_id: "store_a", level: 4 },
              "CHANGE GOVERNANCE"
            )
          ).status
        ).toBe(201)
        // switching autonomy off (level 0) is a safety step and applies at once
        expect(
          (
            await post("/autonomy", {
              action: "supplier_order.cancel",
              store_id: "store_b",
              level: 0,
            })
          ).status
        ).toBe(201)
        expect(
          (await get("/autonomy?action=price.propose&history=true")).data
            .settings
        ).toHaveLength(2)
      })

      it("pauses at once and lifts only as an admin user", async () => {
        const paused = await post("/pauses", {
          scope: "store",
          target: "store_a",
          reason: "incident",
        })
        expect(paused.status).toBe(201)
        expect(
          await resolveGovernance(container).authorize(request())
        ).toMatchObject({ reasons: ["paused"] })
        expect(
          (await get("/pauses?active_only=true")).data.current
        ).toHaveLength(1)
        expect(
          (await post("/pauses", { scope: "store", reason: "incident" })).status
        ).toBe(400)
        const lifted = await post("/pauses/lift", {
          scope: "store",
          target: "store_a",
          reason: "resolved",
        })
        expect(lifted.status).toBe(201)
        expect(
          (await resolveGovernance(container).authorize(request())).decision
        ).toBe("allow")
        expect((await get("/pauses?history=true")).data.history).toHaveLength(2)
      })

      it("resolves an uncertain reservation as an admin user", async () => {
        const r = request({
          action: "supplier_order.submit",
          effect_mode: "simulation",
          amount_minor: 10,
          currency: "eur",
          data_observed_at: new Date().toISOString(),
          resource: { type: "supplier_order", id: "so_r" },
        })
        await svc().authorize(r)
        await svc().confirm(
          { idempotency_key: r.idempotency_key },
          { status: "uncertain" }
        )
        const [row] = (await get("/reservations?state=uncertain")).data
          .reservations
        const scope = row.store_id ?? "global"
        expect(
          (await post(`/reservations/${row.id}/resolve`, { state: "released" }))
            .data.code
        ).toBe("store_required")
        const res = await post(`/reservations/${row.id}/resolve`, {
          state: "released",
          store_id: scope,
        })
        expect([res.status, res.data.reservations[0].state]).toEqual([
          200,
          "released",
        ])
        expect(
          (
            await post(`/reservations/${row.id}/resolve`, {
              state: "released",
              store_id: scope,
            })
          ).status
        ).toBe(409)
      })
    })
  },
})
