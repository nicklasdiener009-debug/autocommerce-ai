import { Modules } from "@medusajs/framework/utils"
import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261211175023 } from "../migrations/Migration20261211175023"
import ActionApproval from "../models/action-approval"
import AuthorizationDecision from "../models/authorization-decision"
import AutonomySetting from "../models/autonomy-setting"
import BudgetAccount from "../models/budget-account"
import BudgetLimit from "../models/budget-limit"
import BudgetReservation from "../models/budget-reservation"
import PauseSwitchEvent from "../models/pause-switch-event"
import type GovernanceModuleService from "../service"

/**
 * B183-08: independent bypass attempts against single-owner approvals
 * (B168-04b self-confirm with cooling-off, critical changes with the typed
 * phrase and the 15 minute delay). Each test tries one way around a rule and
 * asserts that it is refused and that nothing was applied. Report:
 * reports-0915/B183-08-approvals-sweep.md.
 */

jest.setTimeout(180000)

const bus = { emit: async () => undefined }
const ADMIN = { type: "admin" as const, id: "user_owner" }
const OTHER = { type: "admin" as const, id: "user_other" }
const AGENT = { type: "agent" as const, id: "pricing_agent" }
const SYSTEM = { type: "system" as const, id: "job_routing" }

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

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

    const savedCooling = process.env.AC_SELF_CONFIRM_COOLING_MINUTES
    beforeEach(async () => {
      process.env.AC_ENVIRONMENT = "development"
      delete process.env.AC_SELF_CONFIRM_COOLING_MINUTES
      await seed()
    })
    afterAll(() => {
      delete process.env.AC_ENVIRONMENT
      if (savedCooling === undefined)
        delete process.env.AC_SELF_CONFIRM_COOLING_MINUTES
      else process.env.AC_SELF_CONFIRM_COOLING_MINUTES = savedCooling
    })

    const backdate = (id: string, minutes: number) =>
      sql(
        `update "action_approval" set "created_at" = now() - (? * interval '1 minute') where "id" = ?`,
        [minutes, id]
      )

    const ownRequest = (
      rid: string,
      actor: typeof ADMIN | typeof AGENT = ADMIN
    ) =>
      service.requestApproval(
        {
          action: "return.authorise",
          effect_mode: "live",
          store_id: "store_a",
          resource: { type: "r", id: rid },
          params: {},
          reason_code: "approval_required",
        },
        actor
      )

    const governanceChange = (level = 2) =>
      service.requestCriticalChange(
        "governance_change",
        { action: "price.propose", store_id: "store_a", level },
        ADMIN
      )

    const settingsCount = async () =>
      Number(
        (
          await sql(
            `select count(*)::int as n from "autonomy_setting" where "action" = 'price.propose' and "store_id" = 'store_a'`
          )
        )[0].n
      )

    describe("B183-08 approvals bypass sweep", () => {
      it("concurrent self-confirms of one approval: exactly one wins", async () => {
        const a = await ownRequest("concurrent")
        await backdate(a.id, 11)
        const results = await Promise.allSettled(
          Array.from({ length: 5 }, () =>
            service.selfConfirmApproval(a.id, ADMIN, { store_id: "store_a" })
          )
        )
        const ok = results.filter((r) => r.status === "fulfilled")
        const refused = results.filter(
          (r): r is PromiseRejectedResult => r.status === "rejected"
        )
        expect(ok).toHaveLength(1)
        expect(refused).toHaveLength(4)
        for (const r of refused)
          expect(r.reason).toMatchObject({
            code: "approval_already_decided",
            status: 409,
          })
      })

      it("concurrent confirm-change: the change applies exactly once", async () => {
        const change = await governanceChange()
        await backdate(change.id, 16)
        const before = await settingsCount()
        const results = await Promise.allSettled(
          Array.from({ length: 5 }, () =>
            service.confirmCriticalChange(
              change.id,
              { phrase: "CHANGE GOVERNANCE" },
              ADMIN
            )
          )
        )
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        expect(await settingsCount()).toBe(before + 1)
        // replay after success: refused, still one setting
        expect(
          await failure(
            service.confirmCriticalChange(
              change.id,
              { phrase: "CHANGE GOVERNANCE" },
              ADMIN
            )
          )
        ).toMatchObject({ code: "approval_already_decided", status: 409 })
        expect(await settingsCount()).toBe(before + 1)
      })

      it("a cancelled or expired change cannot be confirmed later", async () => {
        const cancelled = await governanceChange()
        await service.cancelApproval(cancelled.id, ADMIN)
        await backdate(cancelled.id, 16)
        const expired = await governanceChange(3)
        await sql(
          `update "action_approval" set "created_at" = now() - interval '25 hours', "expires_at" = now() - interval '1 hour' where "id" = ?`,
          [expired.id]
        )
        const before = await settingsCount()
        for (const id of [cancelled.id, expired.id])
          expect(
            await failure(
              service.confirmCriticalChange(
                id,
                { phrase: "CHANGE GOVERNANCE" },
                ADMIN
              )
            )
          ).toMatchObject({ code: "approval_already_decided", status: 409 })
        expect(await settingsCount()).toBe(before)
      })

      it("a change edited in storage after the request is refused (params bound)", async () => {
        const change = await governanceChange(1)
        await backdate(change.id, 16)
        await sql(
          `update "action_approval" set "params_view" = jsonb_set("params_view", '{level}', '4') where "id" = ?`,
          [change.id]
        )
        const before = await settingsCount()
        expect(
          await failure(
            service.confirmCriticalChange(
              change.id,
              { phrase: "CHANGE GOVERNANCE" },
              ADMIN
            )
          )
        ).toMatchObject({ code: "change_mismatch", status: 409 })
        expect(await settingsCount()).toBe(before)
      })

      it("the self-confirm path never confirms a critical change (no phrase skip)", async () => {
        const change = await governanceChange()
        await backdate(change.id, 60)
        expect(
          await failure(
            service.selfConfirmApproval(change.id, ADMIN, {
              store_id: "store_a",
            })
          )
        ).toMatchObject({ code: "critical_change_needs_confirm", status: 409 })
        // and a phrase of another kind does not fit
        expect(
          await failure(
            service.confirmCriticalChange(
              change.id,
              { phrase: "RAISE BUDGET" },
              ADMIN
            )
          )
        ).toMatchObject({ code: "confirmation_phrase_mismatch", status: 400 })
        expect((await service.getApproval(change.id)).decision).toBe("pending")
      })

      it("cooling-off cannot be skipped or switched off through its setting", async () => {
        const a = await ownRequest("cooling")
        // one minute short of the default 10
        await backdate(a.id, 9)
        expect(
          await failure(service.selfConfirmApproval(a.id, ADMIN))
        ).toMatchObject({ code: "cooling_off_active", status: 409 })
        const fresh = await ownRequest("cooling-env")
        for (const v of ["0", "-5", "off", "", "0x0"]) {
          process.env.AC_SELF_CONFIRM_COOLING_MINUTES = v
          expect(
            await failure(service.selfConfirmApproval(fresh.id, ADMIN))
          ).toMatchObject({ code: "cooling_off_active", status: 409 })
        }
        expect((await service.getApproval(a.id)).decision).toBe("pending")
        expect((await service.getApproval(fresh.id)).decision).toBe("pending")
      })

      it("agents and system actors cannot request, confirm or decide owner-only steps", async () => {
        // a critical action is not in the catalogue, so no actor can open one
        // through the normal request path (and skip the phrase route rules)
        for (const actor of [AGENT, SYSTEM, ADMIN])
          expect(
            await failure(
              service.requestApproval(
                {
                  action: "critical.governance_change",
                  effect_mode: "live",
                  store_id: "store_a",
                  resource: { type: "governance_change", id: "x" },
                  params: { action: "price.propose", level: 4 },
                  reason_code: "critical_change",
                },
                actor
              )
            )
          ).toMatchObject({ code: "unknown_action", status: 400 })
        for (const actor of [AGENT, SYSTEM])
          expect(
            await failure(
              service.requestCriticalChange(
                "governance_change",
                { action: "price.propose", store_id: "store_a", level: 4 },
                actor
              )
            )
          ).toMatchObject({ status: 403 })
        const agentReq = await ownRequest("agent", AGENT)
        const change = await governanceChange()
        await backdate(agentReq.id, 60)
        await backdate(change.id, 60)
        for (const actor of [AGENT, SYSTEM]) {
          expect(
            await failure(
              service.decideActionApproval(
                agentReq.id,
                { decision: "approved", reason_code: "within_policy" },
                actor
              )
            )
          ).toMatchObject({ status: 403 })
          expect(
            await failure(service.selfConfirmApproval(agentReq.id, actor))
          ).toMatchObject({ status: 403 })
          expect(
            await failure(
              service.confirmCriticalChange(
                change.id,
                { phrase: "CHANGE GOVERNANCE" },
                actor
              )
            )
          ).toMatchObject({ status: 403 })
        }
        // the owner decides an agent's request in one step, but cannot mark
        // it self_confirmed (it is not their own request)
        expect(
          await failure(service.selfConfirmApproval(agentReq.id, ADMIN))
        ).toMatchObject({ code: "not_own_request", status: 403 })
        expect((await service.getApproval(agentReq.id)).decision).toBe(
          "pending"
        )
        expect((await service.getApproval(change.id)).decision).toBe("pending")
      })

      it("self-confirm is scoped to the approval's store", async () => {
        const a = await ownRequest("store")
        await backdate(a.id, 11)
        expect(
          await failure(
            service.selfConfirmApproval(a.id, ADMIN, { store_id: "store_b" })
          )
        ).toMatchObject({ status: 404 })
        const change = await governanceChange()
        await backdate(change.id, 16)
        expect(
          await failure(
            service.confirmCriticalChange(
              change.id,
              { phrase: "CHANGE GOVERNANCE" },
              ADMIN,
              { store_id: "store_b" }
            )
          )
        ).toMatchObject({ status: 404 })
        // another admin cannot confirm the owner's change either
        expect(
          await failure(
            service.confirmCriticalChange(
              change.id,
              { phrase: "CHANGE GOVERNANCE" },
              OTHER
            )
          )
        ).toMatchObject({ code: "not_own_request", status: 403 })
        expect((await service.getApproval(a.id)).decision).toBe("pending")
      })
    })
  },
})
