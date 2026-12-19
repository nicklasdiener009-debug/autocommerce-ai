import { Modules } from "@medusajs/framework/utils"
import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import type { AuthorizeRequest } from "../../../lib/ops/governance-port"
import { Migration20261211175023 } from "../migrations/Migration20261211175023"
import ActionApproval from "../models/action-approval"
import AuthorizationDecision from "../models/authorization-decision"
import AutonomySetting from "../models/autonomy-setting"
import BudgetAccount from "../models/budget-account"
import BudgetLimit from "../models/budget-limit"
import BudgetReservation from "../models/budget-reservation"
import PauseSwitchEvent from "../models/pause-switch-event"
import type GovernanceModuleService from "../service"

jest.setTimeout(180000)

/** Records what the module emits (review M1). */
const emitted: { name: string; data: any }[] = []
let failEmit = false
const bus = {
  emit: async (messages: { name: string; data: any }[]) => {
    if (failEmit) throw new Error("bus down")
    emitted.push(...messages)
  },
}

const ADMIN = { type: "admin" as const, id: "user_admin" }
const SYSTEM = { type: "system" as const, id: "job_routing" }
const AGENT = { type: "agent" as const, id: "pricing_agent" }

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

let seq = 0
const key = () => `k-${Date.now()}-${++seq}`

const req = (over: Partial<AuthorizeRequest> = {}): AuthorizeRequest => ({
  actor: SYSTEM,
  action: "price.propose",
  store_id: "store_a",
  market: "nl",
  resource: { type: "product", id: "prod_1" },
  effect_mode: "live",
  params: { note: "x" },
  idempotency_key: key(),
  ...over,
})

/** A live refund in production at level 4 (owner decision D-051). */
const refund = (amount_minor: number, over: Partial<AuthorizeRequest> = {}) =>
  req({
    action: "refund.execute",
    resource: { type: "refund_request", id: `rr_${seq}` },
    amount_minor,
    currency: "eur",
    ...over,
  })

/** A simulated supplier order (simulation_level 4, simulation budget). */
const simOrder = (amount_minor: number, over: Partial<AuthorizeRequest> = {}) =>
  req({
    action: "supplier_order.submit",
    effect_mode: "simulation",
    supplier_id: "sup_1",
    resource: { type: "supplier_order", id: `so_${seq}` },
    amount_minor,
    currency: "eur",
    data_observed_at: new Date().toISOString(),
    ...over,
  })

moduleIntegrationTestRunner<GovernanceModuleService>({
  moduleName: "governance",
  resolve: "./src/modules/governance",
  moduleOptions: {
    pause_cache_ms: 1000,
    agent_actions: { pricing_agent: ["price.propose"] },
  },
  injectedDependencies: { [Modules.EVENT_BUS]: bus },
  moduleModels: [
    ActionApproval,
    AuthorizationDecision,
    AutonomySetting,
    BudgetAccount,
    BudgetLimit,
    BudgetReservation,
    PauseSwitchEvent,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)

    /** Runs the migration's seed statements (tables come from the models). */
    async function seed() {
      const m = new Migration20261211175023({} as never, {} as never)
      await m.up()
      for (const q of m.getQueries() as unknown as string[]) {
        if (
          q.startsWith("insert") ||
          q.includes("IDX_budget_account_tuple_unique")
        )
          await sql(q)
      }
    }

    const env = (value: string | undefined) => {
      if (value === undefined) delete process.env.AC_ENVIRONMENT
      else process.env.AC_ENVIRONMENT = value
    }

    beforeEach(async () => {
      env("development")
      await seed()
    })
    afterAll(() => env(undefined))

    const liveRefundSetup = async (
      limit = 1000,
      over: Record<string, unknown> = {}
    ) => {
      env("production")
      await service.setAutonomy(
        {
          action: "refund.execute",
          level: 4,
          decision_ref: "D-051",
          max_amount_minor: 1_000_000,
          currency: "eur",
          ...over,
        },
        ADMIN
      )
      return service.setBudgetLimit(
        {
          category: "refund",
          period: "total",
          period_start: "2026-01-01T00:00:00.000Z",
          currency: "eur",
          limit_minor: limit,
          decision_ref: "D-051",
        },
        ADMIN
      )
    }

    describe("governance storage", () => {
      it.each([
        "createActionApprovals",
        "updateActionApprovals",
        "deleteActionApprovals",
        "createBudgetReservations",
        "updateBudgetReservations",
        "createBudgetLimits",
        "createBudgetAccounts",
        "createAutonomySettings",
        "createPauseSwitchEvents",
        "softDeletePauseSwitchEvents",
        "createAuthorizationDecisions",
        "restoreAuthorizationDecisions",
      ])("%s throws write_forbidden", async (name) => {
        expect(await failure((service as any)[name]({}))).toMatchObject({
          code: "write_forbidden",
        })
      })

      describe("seed migration", () => {
        it("seeds the real ai budget at 0 EUR and the simulation budgets", async () => {
          const budgets = await service.listBudgets({ limit: 100 })
          const ai = budgets.find(
            (b) => b.category === "ai" && b.mode === "real"
          )
          expect(ai).toMatchObject({
            currency: "eur",
            limit_minor: 0,
            store_id: null,
            period: "total",
          })
          const sim = budgets.filter((b) => b.mode === "simulation")
          expect(sim.map((b) => b.category).sort()).toEqual([
            "advertising",
            "ai",
            "infrastructure",
            "other",
            "refund",
            "supplier_purchase",
          ])
          expect(
            sim.every(
              (b) => b.limit_minor === 1_000_000 && b.currency === "eur"
            )
          ).toBe(true)
          const detail = await service.getBudget(ai!.id)
          expect(detail.limits[0]).toMatchObject({
            version: 1,
            decision_ref: "D-014",
            set_by: "system:seed",
          })
        })
        it("is idempotent and enforces the account tuple with NULLS NOT DISTINCT", async () => {
          await seed()
          expect(await service.listBudgets({ limit: 100 })).toHaveLength(7)
          await expect(
            sql(
              `insert into "budget_account" ("id", "account_key", "category", "mode", "store_id", "period", "period_start", "currency")
               values ('gbac_dup', 'other-key', 'ai', 'real', null, 'total', '1970-01-01T00:00:00.000Z', 'eur')`
            )
          ).rejects.toThrow()
        })
        it("denies a live ai call even in production with a setting, because the budget is 0", async () => {
          env("production")
          await service.setAutonomy(
            {
              action: "ai.invoke",
              level: 4,
              decision_ref: "D-099",
              max_amount_minor: 100,
              currency: "eur",
            },
            ADMIN
          )
          const out = await service.authorize(
            req({ action: "ai.invoke", amount_minor: 1, currency: "eur" })
          )
          expect(out).toMatchObject({
            decision: "deny",
            reasons: ["budget_exceeded"],
          })
          expect(
            await failure(
              service.setBudgetLimit(
                {
                  category: "ai",
                  period: "total",
                  period_start: "1970-01-01T00:00:00.000Z",
                  currency: "eur",
                  limit_minor: 5,
                },
                ADMIN
              )
            )
          ).toMatchObject({ code: "invalid_request", status: 400 })
        })
      })

      describe("authorize", () => {
        it("allows an internal level 4 action, stores it, and repeats it without change", async () => {
          const r = req()
          const first = await service.authorize(r)
          expect(first).toEqual({
            decision: "allow",
            policy_version: "governance-policy-v1",
          })
          expect(await service.authorize(r)).toEqual(first)
          const rows = await sql(
            `select * from "authorization_decision" where "idempotency_key" = ?`,
            [r.idempotency_key]
          )
          expect(rows).toHaveLength(1)
          expect(JSON.stringify(rows[0])).not.toContain("note")
        })

        it("denies a different request under a used key", async () => {
          const r = req()
          await service.authorize(r)
          expect(
            await service.authorize({ ...r, params: { note: "y" } })
          ).toMatchObject({
            decision: "deny",
            reasons: ["idempotency_conflict"],
          })
        })

        it("denies malformed requests without storing them", async () => {
          for (const bad of [
            null,
            { ...req(), idempotency_key: "" },
            { ...req(), idempotency_key: "has space" },
            { ...req(), params: { f: 1.5 } },
            { ...req(), params: null },
            { ...req(), resource: null },
            { ...req(), actor: { type: "robot", id: "x" } },
          ]) {
            expect(await service.authorize(bad as never)).toMatchObject({
              decision: "deny",
              reasons: ["invalid_request"],
            })
          }
          expect(
            await sql(`select * from "authorization_decision"`)
          ).toHaveLength(0)
        })

        it("does not store a deny: the same key is evaluated again", async () => {
          const r = req()
          await service.setPause(
            { scope: "price_changes", reason: "incident" },
            AGENT
          )
          expect(await service.authorize(r)).toMatchObject({
            decision: "deny",
            reasons: ["paused"],
          })
          await service.liftPause(
            { scope: "price_changes", reason: "resolved" },
            ADMIN
          )
          expect((await service.authorize(r)).decision).toBe("allow")
        })

        it("lets an agent act only inside its catalogue entry", async () => {
          expect(
            (await service.authorize(req({ actor: AGENT }))).decision
          ).toBe("allow")
          expect(
            await service.authorize(
              req({ actor: AGENT, action: "refund.request" })
            )
          ).toMatchObject({
            reasons: ["agent_action_not_allowed"],
          })
          expect(
            await service.authorize(
              req({ actor: { type: "agent", id: "unknown_agent" } })
            )
          ).toMatchObject({
            reasons: ["agent_action_not_allowed"],
          })
        })

        it("denies live external effects outside production even with a decision_ref", async () => {
          await service.setAutonomy(
            { action: "price.apply", level: 4, decision_ref: "D-052" },
            ADMIN
          )
          expect(
            await service.authorize(req({ action: "price.apply" }))
          ).toMatchObject({ reasons: ["live_not_enabled"] })
          env("production")
          expect(
            (await service.authorize(req({ action: "price.apply" }))).decision
          ).toBe("allow")
          env("prod") // unknown = misconfigured, fails closed (SEC-0915-02)
          expect(
            await service.authorize(req({ action: "price.apply" }))
          ).toMatchObject({
            decision: "deny",
            reasons: ["environment_misconfigured"],
          })
        })

        it("allows a simulated supplier order against the simulation budget only", async () => {
          const out = await service.authorize(simOrder(500))
          expect(out).toMatchObject({
            decision: "allow",
            reservation_id: expect.stringMatching(/^gbre_/),
          })
          const [res] = await service.listReservations({ limit: 10 })
          expect(res).toMatchObject({
            account_id: "gbac_seed_supplier_purchase_simulation_eur",
            amount_minor: 500,
            state: "reserved",
          })
          env("production")
          expect(await service.authorize(simOrder(500))).toMatchObject({
            reasons: ["simulation_in_production"],
          })
        })

        it("denies stale data and financial actions without an amount", async () => {
          expect(
            await service.authorize(
              simOrder(1, {
                data_observed_at: new Date(
                  Date.now() - 1_000_000
                ).toISOString(),
              })
            )
          ).toMatchObject({ reasons: ["stale_data"] })
          expect(
            await service.authorize(simOrder(1, { amount_minor: undefined }))
          ).toMatchObject({
            reasons: ["amount_required"],
          })
        })

        it("gives budget_missing for an unknown currency and when no account exists", async () => {
          expect(
            await service.authorize(simOrder(1, { currency: "usd" }))
          ).toMatchObject({ reasons: ["budget_missing"] })
          env("production")
          await service.setAutonomy(
            {
              action: "refund.execute",
              level: 4,
              decision_ref: "D-051",
              max_amount_minor: 100,
              currency: "eur",
            },
            ADMIN
          )
          expect(await service.authorize(refund(1))).toMatchObject({
            reasons: ["budget_missing"],
          })
        })
      })

      describe("approvals", () => {
        const cancelSetup = async () => {
          env("production")
          await service.setAutonomy(
            {
              action: "supplier_order.cancel",
              level: 3,
              decision_ref: "D-053",
            },
            ADMIN
          )
        }
        const cancelReq = (over: Partial<AuthorizeRequest> = {}) =>
          req({
            action: "supplier_order.cancel",
            resource: { type: "supplier_order", id: "so_9" },
            params: { reason: "late" },
            ...over,
          })

        it("asks for approval once per request, then allows exactly one consumer", async () => {
          await cancelSetup()
          const first = await service.authorize(cancelReq())
          expect(first).toMatchObject({
            decision: "require_approval",
            reasons: ["approval_required"],
          })
          const approval_id = (first as any).approval_request_id
          const again = await service.authorize(cancelReq())
          expect((again as any).approval_request_id).toBe(approval_id)
          const pending = await service.getApproval(approval_id)
          expect(pending).toMatchObject({
            decision: "pending",
            actor_type: "system",
            actor_id: SYSTEM.id,
            store_id: "store_a",
          })

          expect(
            await service.authorize(cancelReq({ approval_id }))
          ).toMatchObject({ reasons: ["approval_pending"] })
          await service.decideActionApproval(
            approval_id,
            { decision: "approved", reason_code: "evidence_reviewed" },
            ADMIN
          )

          const use = cancelReq({ approval_id })
          expect(await service.authorize(use)).toEqual({
            decision: "allow",
            policy_version: "governance-policy-v1",
            approval_id,
          })
          // same key: the stored allow; another key: consumed
          expect(await service.authorize(use)).toMatchObject({
            decision: "allow",
            approval_id,
          })
          expect(
            await service.authorize(cancelReq({ approval_id }))
          ).toMatchObject({ reasons: ["approval_consumed"] })
          expect(await service.getApproval(approval_id)).toMatchObject({
            consumed_by_key: use.idempotency_key,
          })
        })

        it("refuses an approval for a changed amount, store, parameter or mode", async () => {
          await cancelSetup()
          const first = await service.authorize(cancelReq())
          const approval_id = (first as any).approval_request_id
          await service.decideActionApproval(
            approval_id,
            { decision: "approved", reason_code: "within_policy" },
            ADMIN
          )
          for (const changed of [
            cancelReq({ approval_id, params: { reason: "other" } }),
            cancelReq({ approval_id, store_id: "store_b" }),
            cancelReq({
              approval_id,
              resource: { type: "supplier_order", id: "so_10" },
            }),
          ]) {
            expect(await service.authorize(changed)).toMatchObject({
              reasons: ["approval_params_mismatch"],
            })
          }
          expect(
            await service.authorize(cancelReq({ approval_id: "gapr_missing" }))
          ).toMatchObject({
            reasons: ["approval_not_found"],
          })
          expect(
            (await service.authorize(cancelReq({ approval_id }))).decision
          ).toBe("allow")
        })

        it("lets exactly one of 20 concurrent consumers win", async () => {
          await cancelSetup()
          const approval_id = ((await service.authorize(cancelReq())) as any)
            .approval_request_id
          await service.decideActionApproval(
            approval_id,
            { decision: "approved", reason_code: "evidence_reviewed" },
            ADMIN
          )
          const outcomes = await Promise.all(
            Array.from({ length: 20 }, () =>
              service.authorize(cancelReq({ approval_id }))
            )
          )
          expect(outcomes.filter((o) => o.decision === "allow")).toHaveLength(1)
          expect(
            outcomes.filter(
              (o) =>
                o.decision === "deny" && o.reasons[0] === "approval_consumed"
            )
          ).toHaveLength(19)
        })

        it("lets a level 4 request above the limit continue with an approval, but never past the budget", async () => {
          await liveRefundSetup(1000, {
            max_amount_minor: 100,
            currency: "eur",
          })
          const big = refund(500, {
            resource: { type: "refund_request", id: "rr_big" },
          })
          const asked = await service.authorize(big)
          expect(asked).toMatchObject({
            decision: "require_approval",
            reasons: ["above_autonomy_limit"],
          })
          const approval_id = (asked as any).approval_request_id
          await service.decideActionApproval(
            approval_id,
            { decision: "approved", reason_code: "evidence_reviewed" },
            ADMIN
          )
          const ok = await service.authorize({
            ...big,
            idempotency_key: key(),
            approval_id,
          })
          expect(ok).toMatchObject({
            decision: "allow",
            approval_id,
            reservation_id: expect.any(String),
          })

          const huge = refund(2000, {
            resource: { type: "refund_request", id: "rr_huge" },
          })
          const asked2 = (await service.authorize(huge)) as any
          await service.decideActionApproval(
            asked2.approval_request_id,
            { decision: "approved", reason_code: "evidence_reviewed" },
            ADMIN
          )
          const denied = await service.authorize({
            ...huge,
            idempotency_key: key(),
            approval_id: asked2.approval_request_id,
          })
          expect(denied).toMatchObject({
            decision: "deny",
            reasons: ["budget_exceeded"],
          })
          // the approval was not consumed by the failed attempt
          expect(
            await service.getApproval(asked2.approval_request_id)
          ).toMatchObject({ consumed_at: null })
        })

        it("decides only as admin, once, while pending and unexpired; cancel by requester or admin", async () => {
          const make = (over: Record<string, unknown> = {}) =>
            service.requestApproval(
              {
                action: "return.authorise",
                effect_mode: "live",
                store_id: "store_a",
                resource: { type: "return_request", id: "ret_1" },
                params: {},
                reason_code: "approval_required",
                ...over,
              },
              SYSTEM
            )
          const a = await make()
          expect(a.expires_at.getTime() - a.created_at.getTime()).toBe(
            24 * 3600 * 1000
          )
          for (const actor of [SYSTEM, AGENT]) {
            expect(
              await failure(
                service.decideActionApproval(
                  a.id,
                  { decision: "approved", reason_code: "within_policy" },
                  actor
                )
              )
            ).toMatchObject({
              code: "forbidden",
              status: 403,
            })
          }
          expect(
            await failure(
              service.decideActionApproval(
                a.id,
                { decision: "approved", reason_code: "made_up" },
                ADMIN
              )
            )
          ).toMatchObject({ status: 400 })
          await service.decideActionApproval(
            a.id,
            { decision: "revision_requested", reason_code: "parameters_wrong" },
            ADMIN
          )
          expect(
            await failure(
              service.decideActionApproval(
                a.id,
                { decision: "approved", reason_code: "within_policy" },
                ADMIN
              )
            )
          ).toMatchObject({
            code: "approval_already_decided",
            status: 409,
          })

          const b = await make()
          expect(
            await failure(
              service.cancelApproval(b.id, {
                type: "system",
                id: "someone_else",
              })
            )
          ).toMatchObject({ status: 403 })
          expect(await service.cancelApproval(b.id, SYSTEM)).toMatchObject({
            decision: "cancelled",
          })

          const c = await make({ expires_in_s: 60 })
          await sql(
            `update "action_approval" set "expires_at" = now() - interval '1 second' where "id" = ?`,
            [c.id]
          )
          expect((await service.getApproval(c.id)).decision).toBe("expired")
          expect(
            await failure(
              service.decideActionApproval(
                c.id,
                { decision: "approved", reason_code: "within_policy" },
                ADMIN
              )
            )
          ).toMatchObject({
            code: "approval_expired",
          })
          expect(
            (
              await sql(
                `select "decision" from "action_approval" where "id" = ?`,
                [c.id]
              )
            )[0].decision
          ).toBe("expired")

          const d = await make()
          await sql(
            `update "action_approval" set "expires_at" = now() - interval '1 second' where "id" = ?`,
            [d.id]
          )
          expect(await service.expireApprovals()).toBe(1)
          expect(
            await service.listApprovals({ decision: "expired" })
          ).toHaveLength(2)
          expect(
            await failure(make({ expires_in_s: 8 * 24 * 3600 }))
          ).toMatchObject({ status: 400 })
          expect(await failure(make({ action: "nope.x" }))).toMatchObject({
            code: "unknown_action",
          })
          expect(await failure(make({ amount_minor: 5 }))).toMatchObject({
            code: "invalid_request",
          })
          expect(await failure(make({ params: { f: 0.5 } }))).toMatchObject({
            code: "invalid_params",
          })
        })

        it("refuses self-approval by the requesting admin (SEC-0915-01)", async () => {
          const make = () =>
            service.requestApproval(
              {
                action: "return.authorise",
                effect_mode: "live",
                store_id: "store_a",
                resource: { type: "r", id: "1" },
                params: {},
                reason_code: "approval_required",
              },
              ADMIN
            )
          const a = await make()
          for (const decision of ["rejected", "revision_requested"]) {
            expect(
              await failure(
                service.decideActionApproval(
                  a.id,
                  { decision, reason_code: "insufficient_evidence" },
                  ADMIN
                )
              )
            ).toMatchObject({ code: "self_approval_forbidden", status: 403 })
          }
          expect(
            await failure(
              service.decideActionApproval(
                a.id,
                { decision: "approved", reason_code: "within_policy" },
                ADMIN
              )
            )
          ).toMatchObject({ code: "self_approval_forbidden", status: 403 })
          expect((await service.getApproval(a.id)).decision).toBe("pending")
          // another admin user may decide; the requester may still cancel
          const other = { type: "admin" as const, id: "user_other" }
          expect(
            (
              await service.decideActionApproval(
                a.id,
                { decision: "approved", reason_code: "within_policy" },
                other
              )
            ).decided_by
          ).toBe(other.id)
          const b = await make()
          expect((await service.cancelApproval(b.id, ADMIN)).decision).toBe(
            "cancelled"
          )
        })

        it("self-confirms an owner's own approval only after the cooling-off (B168-04b)", async () => {
          const a = await service.requestApproval(
            {
              action: "return.authorise",
              effect_mode: "live",
              store_id: "store_a",
              resource: { type: "r", id: "self_confirm" },
              params: {},
              reason_code: "approval_required",
            },
            ADMIN
          )
          // one click is still refused, and the marker reason is reserved
          expect(
            await failure(
              service.decideActionApproval(
                a.id,
                { decision: "approved", reason_code: "within_policy" },
                ADMIN
              )
            )
          ).toMatchObject({ code: "self_approval_forbidden", status: 403 })
          expect(
            await failure(
              service.decideActionApproval(
                a.id,
                { decision: "approved", reason_code: "self_confirmed" },
                { type: "admin", id: "user_other" }
              )
            )
          ).toMatchObject({ status: 400 })
          // inside the cooling-off period: 409, still pending
          expect(
            await failure(service.selfConfirmApproval(a.id, ADMIN))
          ).toMatchObject({ code: "cooling_off_active", status: 409 })
          expect((await service.getApproval(a.id)).decision).toBe("pending")
          // only for the requester's own request
          expect(
            await failure(
              service.selfConfirmApproval(a.id, {
                type: "admin",
                id: "user_other",
              })
            )
          ).toMatchObject({ code: "not_own_request", status: 403 })
          await sql(
            `update "action_approval" set "created_at" = now() - interval '11 minutes' where "id" = ?`,
            [a.id]
          )
          const done = await service.selfConfirmApproval(a.id, ADMIN, {
            store_id: "store_a",
          })
          expect(done).toMatchObject({
            decision: "approved",
            decided_by: ADMIN.id,
            decision_reason_code: "self_confirmed",
          })
          expect(
            await failure(service.selfConfirmApproval(a.id, ADMIN))
          ).toMatchObject({ code: "approval_already_decided", status: 409 })
        })

        it("governance changes and budget raises wait 15 minutes and need the typed phrase (B168-04b)", async () => {
          const change = await service.requestCriticalChange(
            "governance_change",
            { action: "price.propose", store_id: "store_a", level: 2 },
            ADMIN
          )
          expect(change).toMatchObject({
            kind: "governance_change",
            phrase: "CHANGE GOVERNANCE",
            decision: "pending",
          })
          expect(change.confirm_after.getTime()).toBeGreaterThanOrEqual(
            change.created_at.getTime() + 15 * 60_000
          )
          // invalid params are refused at request time, not 15 minutes later
          expect(
            await failure(
              service.requestCriticalChange(
                "governance_change",
                { action: "price.propose", level: 9 },
                ADMIN
              )
            )
          ).toMatchObject({ status: 400 })
          // never confirmed through the approval decide route
          expect(
            await failure(
              service.decideActionApproval(
                change.id,
                { decision: "approved", reason_code: "within_policy" },
                { type: "admin", id: "user_other" }
              )
            )
          ).toMatchObject({
            code: "critical_change_needs_confirm",
            status: 409,
          })
          // same click: refused by the delay even with the right phrase
          expect(
            await failure(
              service.confirmCriticalChange(
                change.id,
                { phrase: "CHANGE GOVERNANCE" },
                ADMIN
              )
            )
          ).toMatchObject({ code: "cooling_off_active", status: 409 })
          await sql(
            `update "action_approval" set "created_at" = now() - interval '16 minutes' where "id" = ?`,
            [change.id]
          )
          expect(
            await failure(
              service.confirmCriticalChange(
                change.id,
                { phrase: "change governance please" },
                ADMIN
              )
            )
          ).toMatchObject({ code: "confirmation_phrase_mismatch", status: 400 })
          expect(
            await failure(
              service.confirmCriticalChange(
                change.id,
                { phrase: "CHANGE GOVERNANCE" },
                { type: "admin", id: "user_other" }
              )
            )
          ).toMatchObject({ code: "not_own_request", status: 403 })
          const applied = await service.confirmCriticalChange(
            change.id,
            { phrase: "CHANGE GOVERNANCE" },
            ADMIN
          )
          expect(applied.result).toMatchObject({ level: 2, set_by: ADMIN.id })
          expect(applied.change).toMatchObject({
            decision: "approved",
            decision_reason_code: "self_confirmed",
          })
          expect(applied.change.consumed_at).toBeTruthy()
          // consumed once
          expect(
            await failure(
              service.confirmCriticalChange(
                change.id,
                { phrase: "CHANGE GOVERNANCE" },
                ADMIN
              )
            )
          ).toMatchObject({ code: "approval_already_decided", status: 409 })
        })

        it("stores and returns approval evidence redacted (SEC-0915-16)", async () => {
          const a = await service.requestApproval(
            {
              action: "return.authorise",
              effect_mode: "live",
              store_id: "store_a",
              resource: { type: "r", id: "1" },
              params: {},
              reason_code: "approval_required",
              evidence: {
                ticket: "t_1",
                customer_email: "x",
                note: "call +31 6 12345678",
                "jane@example.com": true,
              },
            },
            SYSTEM
          )
          expect(a.evidence).toEqual({
            ticket: "t_1",
            customer_email: "[redacted]",
            note: "[redacted]",
            "[redacted]_1": "[redacted]",
          })
          expect((await service.getApproval(a.id)).evidence).toEqual(a.evidence)
        })

        it("isolates stores: another store's approval is 404 and cannot be decided", async () => {
          const a = await service.requestApproval(
            {
              action: "return.authorise",
              effect_mode: "live",
              store_id: "store_a",
              resource: { type: "r", id: "1" },
              params: {},
              reason_code: "approval_required",
            },
            SYSTEM
          )
          expect(
            await failure(service.getApproval(a.id, { store_id: "store_b" }))
          ).toMatchObject({ status: 404 })
          expect(
            await failure(
              service.decideActionApproval(
                a.id,
                { decision: "approved", reason_code: "within_policy" },
                ADMIN,
                { store_id: "store_b" }
              )
            )
          ).toMatchObject({ status: 404 })
          expect(
            await service.listApprovals({ store_id: "store_b" })
          ).toHaveLength(0)
          expect(
            await service.listApprovals({ store_id: "store_a" })
          ).toHaveLength(1)
          expect(
            (await service.getApproval(a.id, { store_id: "store_a" })).decision
          ).toBe("pending")
          expect(await failure(service.getApproval("gapr_nope"))).toMatchObject(
            { status: 404 }
          )
        })
      })

      describe("list filters (AG-015-11)", () => {
        const approval = (over: Record<string, unknown> = {}) =>
          service.requestApproval(
            {
              action: "return.authorise",
              effect_mode: "live",
              store_id: "store_a",
              resource: { type: "r", id: `r_${++seq}` },
              params: {},
              reason_code: "approval_required",
              ...over,
            } as never,
            SYSTEM
          )
        const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort()

        it("lists approvals by action, store (including the global scope), decision and page", async () => {
          const a = await approval()
          const b = await approval({ store_id: "store_b" })
          const global = await approval({ store_id: null })
          await service.decideActionApproval(
            b.id,
            { decision: "approved", reason_code: "within_policy" },
            ADMIN,
            { store_id: "store_b" }
          )
          // an approval whose time has passed counts as expired even before the sweep
          const old = await approval()
          await MikroOrmWrapper.forkManager().execute(
            `update "action_approval" set "expires_at" = now() - interval '1 second' where "id" = ?`,
            [old.id]
          )

          expect(
            ids(await service.listApprovals({ action: "return.authorise" }))
          ).toEqual(ids([a, b, global, old]))
          expect(
            await service.listApprovals({ action: "refund.execute" })
          ).toEqual([])
          expect(ids(await service.listApprovals({ store_id: null }))).toEqual([
            global.id,
          ])
          expect(
            ids(await service.listApprovals({ store_id: "store_b" }))
          ).toEqual([b.id])
          expect(
            ids(await service.listApprovals({ decision: "pending" }))
          ).toEqual(ids([a, global]))
          expect(
            ids(await service.listApprovals({ decision: "approved" }))
          ).toEqual([b.id])
          expect(
            ids(await service.listApprovals({ decision: "expired" }))
          ).toEqual([old.id])
          // filters combine, newest first, and the page is bounded
          expect(
            ids(
              await service.listApprovals({
                store_id: "store_a",
                decision: "pending",
                action: "return.authorise",
              })
            )
          ).toEqual([a.id])
          const page = await service.listApprovals({ limit: 2 })
          expect(page).toHaveLength(2)
          const next = await service.listApprovals({ limit: 2, offset: 2 })
          expect(ids(next).filter((i) => ids(page).includes(i))).toEqual([])
        })

        it("lists budget accounts by store scope", async () => {
          const all = await service.listBudgets({ limit: 100 })
          const global = await service.listBudgets({
            store_id: null,
            limit: 100,
          })
          expect(global.length).toBeGreaterThan(0)
          expect(global.length).toBeLessThanOrEqual(all.length)
          expect(global.every((x) => x.store_id === null)).toBe(true)
          expect(await service.listBudgets({ store_id: "store_none" })).toEqual(
            []
          )
          const ai = await service.listBudgets({ category: "ai", mode: "real" })
          expect(
            ai.every((x) => x.category === "ai" && x.mode === "real")
          ).toBe(true)
          expect(await service.listBudgets({ limit: 1 })).toHaveLength(1)
        })
      })

      describe("budgets", () => {
        it("holds the limit under 50 parallel reservations", async () => {
          await liveRefundSetup(1000)
          const outcomes = await Promise.all(
            Array.from({ length: 50 }, (_, i) =>
              service.authorize(
                refund(30, { resource: { type: "rr", id: `p${i}` } })
              )
            )
          )
          const allowed = outcomes.filter((o) => o.decision === "allow")
          expect(allowed).toHaveLength(33)
          expect(
            outcomes.filter(
              (o) => o.decision === "deny" && o.reasons[0] === "budget_exceeded"
            )
          ).toHaveLength(17)
          const [budget] = await service.listBudgets({
            category: "refund",
            mode: "real",
          })
          expect(budget.spent_minor).toBe(990)
          expect(budget.spent_minor).toBeLessThanOrEqual(budget.limit_minor!)
        })

        it("reserves store and global accounts together, and the tighter one decides", async () => {
          await liveRefundSetup(1000)
          await service.setBudgetLimit(
            {
              category: "refund",
              store_id: "store_a",
              period: "month",
              period_start: "2026-01-01T00:00:00.000Z",
              currency: "eur",
              limit_minor: 100,
              decision_ref: "D-051",
            },
            ADMIN
          )
          const ok = await service.authorize(refund(60))
          expect(ok.decision).toBe("allow")
          const reservations = await service.listReservations({
            store_id: "store_a",
          })
          expect(reservations).toHaveLength(2)
          expect(await service.authorize(refund(60))).toMatchObject({
            reasons: ["budget_exceeded"],
          })
          // store_b only sees the global account
          expect(
            (await service.authorize(refund(60, { store_id: "store_b" })))
              .decision
          ).toBe("allow")
        })

        it("versions limits, admin only, and counts uncertain but not released", async () => {
          const b = await liveRefundSetup(100)
          expect(
            await failure(
              service.setBudgetLimit(
                {
                  category: "refund",
                  period: "total",
                  period_start: "2026-01-01T00:00:00.000Z",
                  currency: "eur",
                  limit_minor: 1,
                },
                SYSTEM
              )
            )
          ).toMatchObject({ status: 403 })
          const r1 = refund(60)
          await service.authorize(r1)
          await service.confirm(
            { idempotency_key: r1.idempotency_key },
            { status: "uncertain" }
          )
          expect(await service.authorize(refund(60))).toMatchObject({
            reasons: ["budget_exceeded"],
          })
          const raise = {
            category: "refund" as const,
            period: "total" as const,
            period_start: "2026-01-01T00:00:00.000Z",
            currency: "eur",
            limit_minor: 200,
          }
          // raising a real limit needs an owner decision
          expect(
            await failure(service.setBudgetLimit(raise, ADMIN))
          ).toMatchObject({ code: "decision_ref_required", status: 400 })
          const raised = await service.setBudgetLimit(
            { ...raise, decision_ref: "D-055" },
            ADMIN
          )
          expect(raised).toMatchObject({
            id: b.id,
            limit_minor: 200,
            limit_version: 2,
            spent_minor: 60,
          })
          const r2 = refund(60)
          expect((await service.authorize(r2)).decision).toBe("allow")
          await service.confirm(
            { idempotency_key: r2.idempotency_key },
            { status: "failed" }
          )
          expect((await service.getBudget(b.id)).spent_minor).toBe(60)
          expect(
            (await service.getBudget(b.id)).limits.map((l) => l.version)
          ).toEqual([2, 1])
          expect(
            await failure(service.getBudget(b.id, { store_id: "store_x" }))
          ).toMatchObject({ status: 404 })
          expect(
            await failure(
              service.setBudgetLimit(
                {
                  category: "refund",
                  period: "total",
                  period_start: "2026-01-01T00:00:00.000Z",
                  currency: "eur",
                  limit_minor: 1.5,
                } as never,
                ADMIN
              )
            )
          ).toMatchObject({ status: 400 })
        })

        it("maps confirm outcomes and reports overruns", async () => {
          await liveRefundSetup(100)
          const r = refund(50)
          await service.authorize(r)
          const ref = { idempotency_key: r.idempotency_key }
          await service.confirm(ref, { status: "succeeded" })
          expect(
            (
              await service.listReservations({
                idempotency_key: r.idempotency_key,
              })
            )[0].state
          ).toBe("committed")
          await service.confirm(ref, { status: "succeeded" })
          expect(
            await service.confirmDetailed(ref, {
              status: "succeeded",
              amount_minor: 120,
            })
          ).toEqual({
            budget_overrun: [
              {
                account_id: expect.any(String),
                reservation_id: expect.any(String),
                store_id: "store_a",
                currency: "eur",
                limit_minor: 100,
                spent_minor: 120,
              },
            ],
          })
          const [row] = await service.listReservations({
            idempotency_key: r.idempotency_key,
          })
          expect(row).toMatchObject({ state: "confirmed", amount_minor: 120 })
          // M1: stored on the reservation and emitted as an event
          expect(row.overrun_at).toBeInstanceOf(Date)
          expect(
            await service.listReservations({ overrun: true })
          ).toHaveLength(1)
          const event = emitted.find(
            (e) => e.data.entity.reservation_id === row.id
          )
          expect(event).toMatchObject({
            name: "ac.governance.budget_overrun",
            data: {
              type: "ac.governance.budget_overrun",
              version: 1,
              source: "governance",
              store_id: "store_a",
              correlation_id: r.idempotency_key,
              idempotency_key: `overrun:${row.id}`,
              payload: { currency: "eur", limit_minor: 100, spent_minor: 120 },
            },
          })
          expect(
            await failure(service.confirm(ref, { status: "failed" }))
          ).toMatchObject({ code: "confirm_conflict", status: 409 })
          expect(
            await failure(
              service.confirm({ idempotency_key: "nope" }, { status: "failed" })
            )
          ).toMatchObject({ status: 404 })
          expect(
            await failure(
              service.confirm({ idempotency_key: "" }, { status: "failed" })
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(service.confirm(ref, { status: "done" } as never))
          ).toMatchObject({ status: 400 })

          const r2 = refund(10)
          env("production")
          // over the limit already: no room
          expect(await service.authorize(r2)).toMatchObject({
            reasons: ["budget_exceeded"],
          })

          // confirm of a non-financial allow changes nothing
          const p = req()
          await service.authorize(p)
          expect(
            await service.confirmDetailed(
              { idempotency_key: p.idempotency_key },
              { status: "failed" }
            )
          ).toEqual({ budget_overrun: [] })
        })

        it("lets an admin resolve an uncertain reservation", async () => {
          await liveRefundSetup(100)
          const r = refund(40)
          await service.authorize(r)
          await service.confirm(
            { idempotency_key: r.idempotency_key },
            { status: "uncertain" }
          )
          const [row] = await service.listReservations({
            idempotency_key: r.idempotency_key,
          })
          expect(
            await failure(
              service.resolveReservation(row.id, { state: "released" }, SYSTEM)
            )
          ).toMatchObject({ status: 403 })
          expect(
            await failure(
              service.resolveReservation(
                row.id,
                { state: "reserved" } as never,
                ADMIN
              )
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(
              service.resolveReservation(
                row.id,
                { state: "confirmed", amount_minor: -1 },
                ADMIN
              )
            )
          ).toMatchObject({ status: 400 })
          expect(
            await service.resolveReservation(
              row.id,
              { state: "confirmed", amount_minor: 35 },
              ADMIN
            )
          ).toMatchObject([{ state: "confirmed", amount_minor: 35 }])
          expect(
            await failure(
              service.resolveReservation(row.id, { state: "released" }, ADMIN)
            )
          ).toMatchObject({ code: "reservation_not_open" })
          expect(
            await failure(
              service.resolveReservation(
                "gbre_nope",
                { state: "released" },
                ADMIN
              )
            )
          ).toMatchObject({ status: 404 })
        })
      })

      describe("review fixes", () => {
        it("M2: a live financial action without an autonomy limit needs an approval", async () => {
          env("production")
          await service.setAutonomy(
            { action: "refund.execute", level: 4, decision_ref: "D-051" },
            ADMIN
          )
          await service.setBudgetLimit(
            {
              category: "refund",
              period: "total",
              period_start: "2026-01-01T00:00:00.000Z",
              currency: "eur",
              limit_minor: 1000,
              decision_ref: "D-051",
            },
            ADMIN
          )
          expect(await service.authorize(refund(5))).toMatchObject({
            decision: "require_approval",
            reasons: ["no_autonomy_limit"],
          })
        })

        it("M3: stores a redacted canonical copy of the params and returns it", async () => {
          const a = await service.requestApproval(
            {
              action: "return.authorise",
              effect_mode: "live",
              store_id: "store_a",
              resource: { type: "return_request", id: "ret_9" },
              params: {
                z_lines: [{ sku: "A", qty: 1 }],
                customer_email: "x",
                note: "call +31 6 1234 5678",
              },
              reason_code: "approval_required",
            },
            SYSTEM
          )
          const read = await service.getApproval(a.id)
          expect(read.params).toEqual({
            customer_email: "[redacted]",
            note: "[redacted]",
            z_lines: [{ qty: 1, sku: "A" }],
          })
          // the hash still binds the full, unredacted params
          expect(read.params_hash).toMatch(/^[0-9a-f]{64}$/)
        })

        it("keeps the overrun when the event bus fails", async () => {
          await liveRefundSetup(100)
          const r = refund(50)
          await service.authorize(r)
          failEmit = true
          try {
            const out = await service.confirmDetailed(
              { idempotency_key: r.idempotency_key },
              { status: "succeeded", amount_minor: 150 }
            )
            expect(out.budget_overrun).toHaveLength(1)
          } finally {
            failEmit = false
          }
          expect(
            await service.listReservations({ overrun: true })
          ).toHaveLength(1)
        })

        it("L5: a committed reservation is never released by confirm", async () => {
          await liveRefundSetup(100)
          const r = refund(30)
          await service.authorize(r)
          const ref = { idempotency_key: r.idempotency_key }
          await service.confirm(ref, { status: "succeeded" })
          expect(
            await failure(service.confirm(ref, { status: "failed" }))
          ).toMatchObject({ code: "confirm_conflict" })
          await service.confirm(ref, { status: "uncertain" })
          expect(
            (
              await service.listReservations({
                idempotency_key: r.idempotency_key,
              })
            )[0].state
          ).toBe("uncertain")
        })

        it("L6: resolve settles the store and global twins together, store-scoped", async () => {
          await liveRefundSetup(1000)
          await service.setBudgetLimit(
            {
              category: "refund",
              store_id: "store_a",
              period: "total",
              period_start: "2026-01-01T00:00:00.000Z",
              currency: "eur",
              limit_minor: 500,
              decision_ref: "D-051",
            },
            ADMIN
          )
          const r = refund(40)
          await service.authorize(r)
          await service.confirm(
            { idempotency_key: r.idempotency_key },
            { status: "uncertain" }
          )
          const twins = await service.listReservations({
            idempotency_key: r.idempotency_key,
          })
          expect(twins).toHaveLength(2)
          expect(
            await failure(
              service.resolveReservation(
                twins[0].id,
                { state: "released" },
                ADMIN,
                {
                  store_id: "store_b",
                }
              )
            )
          ).toMatchObject({ status: 404 })
          const out = await service.resolveReservation(
            twins[0].id,
            { state: "released" },
            ADMIN,
            { store_id: "store_a" }
          )
          expect(out.map((x) => x.state)).toEqual(["released", "released"])
        })

        it("L7: an admin may withdraw an approved, unconsumed approval, not a consumed one", async () => {
          env("production")
          await service.setAutonomy(
            {
              action: "supplier_order.cancel",
              level: 3,
              decision_ref: "D-053",
            },
            ADMIN
          )
          const r = req({
            action: "supplier_order.cancel",
            resource: { type: "supplier_order", id: "so_w" },
          })
          const a1 = ((await service.authorize(r)) as any).approval_request_id
          await service.decideActionApproval(
            a1,
            { decision: "approved", reason_code: "within_policy" },
            ADMIN
          )
          expect(
            await failure(service.cancelApproval(a1, SYSTEM))
          ).toMatchObject({ code: "approval_already_decided" })
          expect(await service.cancelApproval(a1, ADMIN)).toMatchObject({
            decision: "cancelled",
            decision_reason_code: "cancelled_by_admin",
          })
          expect(
            await service.authorize({
              ...r,
              idempotency_key: key(),
              approval_id: a1,
            })
          ).toMatchObject({ reasons: ["approval_cancelled"] })

          const r2 = { ...r, resource: { type: "supplier_order", id: "so_w2" } }
          const a2 = (
            (await service.authorize({ ...r2, idempotency_key: key() })) as any
          ).approval_request_id
          await service.decideActionApproval(
            a2,
            { decision: "approved", reason_code: "within_policy" },
            ADMIN
          )
          await service.authorize({
            ...r2,
            idempotency_key: key(),
            approval_id: a2,
          })
          expect(
            await failure(service.cancelApproval(a2, ADMIN))
          ).toMatchObject({
            code: "approval_already_decided",
          })
        })

        it("L8: a malformed actor id is a deny, not an error", async () => {
          env("production")
          await service.setAutonomy(
            {
              action: "supplier_order.cancel",
              level: 3,
              decision_ref: "D-053",
            },
            ADMIN
          )
          expect(
            await service.authorize(
              req({
                action: "supplier_order.cancel",
                actor: { type: "system", id: "has space" },
              })
            )
          ).toMatchObject({ decision: "deny", reasons: ["invalid_request"] })
        })

        it("L11: a new real account above 0 needs an owner decision_ref", async () => {
          const input = {
            category: "advertising" as const,
            period: "month" as const,
            period_start: "2026-01-01T00:00:00.000Z",
            currency: "eur",
            limit_minor: 10,
          }
          expect(
            await failure(service.setBudgetLimit(input, ADMIN))
          ).toMatchObject({ code: "decision_ref_required", status: 400 })
          expect(
            (await service.setBudgetLimit({ ...input, limit_minor: 0 }, ADMIN))
              .limit_minor
          ).toBe(0)
          // existing account: raising needs a decision, lowering does not
          expect(
            await failure(service.setBudgetLimit(input, ADMIN))
          ).toMatchObject({ code: "decision_ref_required" })
          expect(
            (
              await service.setBudgetLimit(
                { ...input, decision_ref: "D-054" },
                ADMIN
              )
            ).limit_version
          ).toBe(2)
          expect(
            (await service.setBudgetLimit({ ...input, limit_minor: 5 }, ADMIN))
              .limit_version
          ).toBe(3)
          expect(
            (await service.setBudgetLimit({ ...input, limit_minor: 5 }, ADMIN))
              .limit_version
          ).toBe(4)
          // a later account superseding it needs one again, and is logged
          expect(
            (
              await service.setBudgetLimit(
                {
                  ...input,
                  period_start: "2026-06-01T00:00:00.000Z",
                  decision_ref: "D-054",
                },
                ADMIN
              )
            ).limit_minor
          ).toBe(10)
          expect(
            (
              await service.setBudgetLimit(
                { ...input, mode: "simulation", limit_minor: 50 },
                ADMIN
              )
            ).limit_minor
          ).toBe(50)
        })
      })

      describe("autonomy", () => {
        it("needs an owner decision for level 3+ on outside effects, admin only", async () => {
          expect(
            await failure(
              service.setAutonomy({ action: "price.apply", level: 3 }, ADMIN)
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(
              service.setAutonomy({ action: "price.apply", level: 1 }, SYSTEM)
            )
          ).toMatchObject({ status: 403 })
          expect(
            await failure(
              service.setAutonomy({ action: "price.apply", level: 1 }, AGENT)
            )
          ).toMatchObject({ status: 403 })
          expect(
            await failure(
              service.setAutonomy({ action: "nope.x", level: 1 }, ADMIN)
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(
              service.setAutonomy(
                { action: "price.propose", level: 4, max_amount_minor: 5 },
                ADMIN
              )
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(
              service.setAutonomy(
                { action: "price.propose", level: 4, currency: "eur" },
                ADMIN
              )
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(
              service.setAutonomy({ action: "price.propose", level: 6 }, ADMIN)
            )
          ).toMatchObject({ status: 400 })
          expect(
            await service.setAutonomy(
              { action: "price.propose", level: 3 },
              ADMIN
            )
          ).toMatchObject({ level: 3, decision_ref: null })
        })

        it("lets the latest setting per scope win, and the most specific scope apply", async () => {
          await service.setAutonomy(
            { action: "price.propose", level: 2 },
            ADMIN
          )
          expect(await service.authorize(req())).toMatchObject({
            reasons: ["recommend_only"],
          })
          await service.setAutonomy(
            { action: "price.propose", level: 4 },
            ADMIN
          )
          expect((await service.authorize(req())).decision).toBe("allow")
          await service.setAutonomy(
            { action: "price.propose", store_id: "store_a", level: 0 },
            ADMIN
          )
          expect(await service.authorize(req())).toMatchObject({
            reasons: ["disabled"],
          })
          expect(
            (await service.authorize(req({ store_id: "store_b" }))).decision
          ).toBe("allow")
          const current = await service.listAutonomy({
            action: "price.propose",
          })
          expect(current.map((s) => [s.store_id, s.level])).toEqual(
            expect.arrayContaining([
              [null, 4],
              ["store_a", 0],
            ])
          )
          expect(current).toHaveLength(2)
          expect(
            await service.listAutonomy({
              action: "price.propose",
              history: true,
            })
          ).toHaveLength(3)
          expect(
            await service.listAutonomy({ store_id: "store_a" })
          ).toHaveLength(1)
          expect(await service.listAutonomy({ store_id: null })).toHaveLength(1)
        })
      })

      describe("pauses", () => {
        it("lets any actor pause, only an admin lift, and blocks the next authorize at once", async () => {
          expect((await service.authorize(req())).decision).toBe("allow")
          await service.setPause(
            { scope: "global", reason: "incident" },
            SYSTEM
          )
          expect(await service.authorize(req())).toMatchObject({
            reasons: ["paused"],
          })
          expect(await service.isPaused({ action: "price.propose" })).toBe(true)
          expect(
            await failure(
              service.liftPause({ scope: "global", reason: "resolved" }, SYSTEM)
            )
          ).toMatchObject({ status: 403 })
          expect(
            await failure(
              service.liftPause({ scope: "global", reason: "resolved" }, AGENT)
            )
          ).toMatchObject({ status: 403 })
          await service.liftPause(
            { scope: "global", reason: "resolved" },
            ADMIN
          )
          expect(await service.isPaused({ action: "price.propose" })).toBe(
            false
          )
          const { current, history } = await service.listPauses({
            history: true,
          })
          expect(current).toHaveLength(1)
          expect(current[0]).toMatchObject({ active: false, set_by: ADMIN.id })
          expect(history!.map((h) => h.active)).toEqual([false, true])
          expect(
            (await service.listPauses({ active_only: true })).current
          ).toHaveLength(0)
        })

        it("sees a pause written elsewhere within the cache window (at most 5 s)", async () => {
          expect(
            await service.isPaused({
              action: "price.propose",
              store_id: "store_a",
            })
          ).toBe(false)
          await sql(
            `insert into "pause_switch_event" ("id", "scope_key", "scope", "target", "active", "reason", "set_by_type", "set_by", "set_at")
             values ('gpse_ext', '["store","store_a"]', 'store', 'store_a', true, 'incident', 'admin', 'u', now())`
          )
          await new Promise((r) => setTimeout(r, 1100))
          expect(
            await service.isPaused({
              action: "price.propose",
              store_id: "store_a",
            })
          ).toBe(true)
          expect(await service.authorize(req())).toMatchObject({
            reasons: ["paused"],
          })
          expect(
            (await service.authorize(req({ store_id: "store_b" }))).decision
          ).toBe("allow")
        })

        it("validates targets and maps supplier pauses", async () => {
          for (const bad of [
            { scope: "store", reason: "x" },
            { scope: "agent", reason: "x" },
            { scope: "action_category", target: "everything", reason: "x" },
            { scope: "global", target: "x", reason: "x" },
            { scope: "global", reason: "Free text!" },
          ]) {
            expect(
              await failure(service.setPause(bad as never, ADMIN))
            ).toMatchObject({ status: 400 })
          }
          expect(
            await failure(
              service.setPause({ scope: "global", reason: "x" }, {
                type: "robot",
                id: "x",
              } as never)
            )
          ).toMatchObject({ status: 400 })
          await service.setPause(
            {
              scope: "supplier_orders",
              target: "sup_2",
              reason: "supplier_down",
            },
            AGENT
          )
          expect((await service.authorize(simOrder(1))).decision).toBe("allow")
          expect(
            await service.authorize(simOrder(1, { supplier_id: "sup_2" }))
          ).toMatchObject({ reasons: ["paused"] })
          await service.setPause(
            {
              scope: "action_category",
              target: "restricted",
              reason: "incident",
            },
            ADMIN
          )
          expect(await service.authorize(simOrder(1))).toMatchObject({
            reasons: ["paused"],
          })
          expect(await service.isPaused({ action: "nope" })).toBe(true)
          expect(await service.isPaused(null as never)).toBe(true)
        })
      })

      describe("dry run", () => {
        it("evaluates without writing anything", async () => {
          env("production")
          await service.setAutonomy(
            {
              action: "supplier_order.cancel",
              level: 3,
              decision_ref: "D-053",
            },
            ADMIN
          )
          const before = await sql(
            `select count(*)::int as n from "action_approval"`
          )
          const out = await service.evaluateDryRun(
            req({ action: "supplier_order.cancel" })
          )
          expect(out).toMatchObject({ decision: "require_approval", level: 3 })
          expect(
            await sql(`select count(*)::int as n from "action_approval"`)
          ).toEqual(before)
          env("development")
          expect(await service.evaluateDryRun(simOrder(5))).toMatchObject({
            decision: "allow",
            budget: {
              category: "supplier_purchase",
              mode: "simulation",
              amount_minor: 5,
            },
          })
          expect(await service.listReservations()).toHaveLength(0)
          expect(await service.evaluateDryRun(null as never)).toMatchObject({
            decision: "deny",
            reasons: ["invalid_request"],
          })
          expect(
            await service.evaluateDryRun(req({ action: "nope.x" }))
          ).toMatchObject({ decision: "deny" })
        })
      })
    })
  },
})
