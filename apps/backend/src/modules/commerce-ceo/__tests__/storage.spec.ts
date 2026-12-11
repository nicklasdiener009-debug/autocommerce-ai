import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import type { DecisionDraft } from "../../../lib/commerce-ceo/rules"
import BusinessDecision from "../models/business-decision"
import BusinessObjective from "../models/business-objective"
import BusinessReport from "../models/business-report"
import LearningRecord from "../models/learning-record"
import OperatingCycle from "../models/operating-cycle"
import type CommerceCeoModuleService from "../service"

jest.setTimeout(120000)

const A = "acstore_ceo_a"
const B = "acstore_ceo_b"
const admin = { type: "admin" as const, id: "user_1" }
const system = { type: "system" as const, id: "commerce-ceo-cycle-job" }
const agent = { type: "agent" as const, id: "ceo_planner" }

const draft = (trigger = "objective_miss:orders.count_24h"): DecisionDraft => ({
  agent_id: "ceo_planner",
  trigger,
  objective_version: "ops@v1",
  evidence: [
    {
      source: "orders",
      metric: "orders.count_24h",
      value: 1,
      label: "actual",
      observed_at: "2026-12-11T11:00:00.000Z",
      target: { op: "min", value: 3 },
    },
  ],
  alternatives: [
    { option: "no_action", summary_code: "metric_stays_off_target" },
  ],
  recommendation: {
    kind: "review",
    escalation: "owner_review",
    note_code: "x",
  },
  expected_impact: {
    label: "estimated",
    metric: "orders.count_24h",
    direction: "increase",
    target: 3,
    baseline: 1,
  },
  risk: "low",
  confidence_bp: 5000,
  financial_impact_minor: null,
  financial_impact_label: "unknown",
  rules_version: "ceo-rules-v1",
})
const miss = {
  label: "actual" as const,
  metric: "orders.count_24h" as const,
  baseline: 1,
  observed: 1,
  target: { op: "min" as const, value: 3 },
  met: false,
  observed_at: "2026-12-12T11:00:00.000Z",
}
const limits = { max_steps: 10, max_runtime_ms: 60_000 }

moduleIntegrationTestRunner<CommerceCeoModuleService>({
  moduleName: "commerce_ceo",
  resolve: "./src/modules/commerce-ceo",
  moduleModels: [
    BusinessObjective,
    BusinessDecision,
    OperatingCycle,
    LearningRecord,
    BusinessReport,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params) as Promise<any[]>

    describe("objectives", () => {
      it("versions per store and key; only an admin user sets one", async () => {
        const targets = [
          { metric: "orders.count_24h" as const, op: "min" as const, value: 3 },
        ]
        const v1 = await service.setObjective(A, { key: "ops", targets }, admin)
        const v2 = await service.setObjective(
          A,
          { key: "ops", targets: [{ ...targets[0], value: 5 }] },
          admin
        )
        expect([v1.version, v2.version]).toEqual([1, 2])
        const active = await service.listObjectives(A)
        expect(active.map((o) => [o.key, o.version, o.status])).toEqual([
          ["ops", 2, "active"],
        ])
        expect(
          (await service.listObjectives(A, { history: true })).map(
            (o) => o.status
          )
        ).toEqual(["active", "superseded"])
        expect(await service.listObjectives(B)).toEqual([])
        await expect(
          service.setObjective(A, { key: "ops", targets }, agent)
        ).rejects.toMatchObject({ status: 403 })
        await expect(
          service.setObjective(A, { key: "ops", targets }, system)
        ).rejects.toMatchObject({ status: 403 })
        await expect(
          service.setObjective(A, { key: "ops", targets: [] }, admin)
        ).rejects.toMatchObject({ code: "invalid_request" })
        await expect(
          service.listObjectives(A, { key: "Bad Key" })
        ).rejects.toMatchObject({ status: 400 })
        expect(await service.storesWithObjectives()).toEqual([A])
      })

      it("keeps one active version under concurrent writes", async () => {
        const targets = [
          {
            metric: "support.open_cases" as const,
            op: "max" as const,
            value: 1,
          },
        ]
        await Promise.all(
          Array.from({ length: 8 }, () =>
            service.setObjective(A, { key: "support", targets }, admin)
          )
        )
        const rows = await service.listObjectives(A, {
          key: "support",
          history: true,
        })
        expect(rows.map((r) => r.version)).toEqual([8, 7, 6, 5, 4, 3, 2, 1])
        expect(rows.filter((r) => r.status === "active")).toHaveLength(1)
      })
    })

    describe("decisions", () => {
      it("are idempotent per key and invisible from another store", async () => {
        const a = await service.recordDecision(
          A,
          null,
          draft(),
          "k:1",
          "governance-policy-v1"
        )
        expect(a.decision.policy_version).toBe("governance-policy-v1")
        const again = await service.recordDecision(A, null, draft(), "k:1")
        expect(a.created).toBe(true)
        expect(again).toEqual({ decision: a.decision, created: false })
        expect(a.decision).toMatchObject({
          execution_status: "recorded",
          financial_impact_minor: null,
          financial_impact_label: "unknown",
          outcome: null,
        })
        await expect(
          service.recordDecision(B, null, draft(), "k:1")
        ).rejects.toMatchObject({ code: "idempotency_conflict", status: 409 })
        await expect(
          service.getDecision(a.decision.id, B)
        ).rejects.toMatchObject({ status: 404 })
        expect((await service.listDecisions(B)).count).toBe(0)
        await expect(
          service.linkApproval(a.decision.id, B, "gapr_x")
        ).rejects.toMatchObject({ status: 404 })
        expect(
          (await service.getDecision(a.decision.id, A)).approval_id
        ).toBeNull()
        expect(
          await service.syncApprovalStatus(a.decision.id, B, "approved")
        ).toBe(false)
        await expect(
          service.recordDecision(
            A,
            null,
            { ...draft(), confidence_bp: 10001 },
            "k:2"
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.recordDecision(A, null, draft(), "")
        ).rejects.toMatchObject({ status: 400 })
      })

      it("link an approval once and mirror its answer only while awaiting", async () => {
        const { decision } = await service.recordDecision(
          A,
          "bcyc_1",
          draft(),
          "k:3"
        )
        expect(
          await service.findOpenDecision(A, "ceo_planner", decision.trigger)
        ).toMatchObject({ id: decision.id })
        const linked = await service.linkApproval(decision.id, A, "gapr_1")
        expect(linked).toMatchObject({
          approval_id: "gapr_1",
          execution_status: "awaiting_approval",
        })
        expect(
          (await service.linkApproval(decision.id, A, "gapr_2")).approval_id
        ).toBe("gapr_1")
        expect((await service.awaitingApproval(A)).map((d) => d.id)).toEqual([
          decision.id,
        ])
        expect(
          await service.syncApprovalStatus(decision.id, A, "rejected")
        ).toBe(true)
        expect(
          await service.syncApprovalStatus(decision.id, A, "approved")
        ).toBe(false)
        expect(
          await service.findOpenDecision(A, "ceo_planner", decision.trigger)
        ).toBeNull()
        await expect(
          service.syncApprovalStatus(decision.id, A, "recorded" as never)
        ).rejects.toMatchObject({ status: 400 })
        const other = await service.recordDecision(
          A,
          null,
          draft("objective_miss:x"),
          "k:4"
        )
        await service.markBlocked(other.decision.id, A)
        expect(
          (await service.getDecision(other.decision.id, A)).execution_status
        ).toBe("blocked")
        expect(
          (await service.listDecisions(A, { execution_status: "blocked" }))
            .count
        ).toBe(1)
        expect(
          (
            await service.listDecisions(A, {
              cycle_id: "bcyc_1",
              agent_id: "ceo_planner",
            })
          ).count
        ).toBe(1)
        await expect(
          service.listDecisions(A, { execution_status: "nope" as never })
        ).rejects.toMatchObject({ status: 400 })
      })

      it("store each outcome once with a learning record, and propose after three misses", async () => {
        const ids: string[] = []
        for (let i = 0; i < 3; i++) {
          const { decision } = await service.recordDecision(
            A,
            null,
            draft(),
            `k:o${i}`
          )
          ids.push(decision.id)
        }
        const before = new Date(Date.now() + 1000)
        expect((await service.dueForOutcome(A, before)).length).toBe(3)
        const r1 = await service.recordOutcome(ids[0], A, miss)
        const r2 = await service.recordOutcome(ids[1], A, miss)
        const r3 = await service.recordOutcome(ids[2], A, miss)
        expect([r1, r2, r3].map((r) => r.learning?.proposal_status)).toEqual([
          "none",
          "none",
          "proposed",
        ])
        expect(r3.learning?.suggested_change).toMatchObject({
          change: "review_rule",
          rule_id: "ceo_planner:objective_miss:orders.count_24h",
        })
        const repeat = await service.recordOutcome(ids[0], A, {
          ...miss,
          met: true,
        })
        expect(repeat.learning).toBeNull()
        expect(repeat.decision.outcome).toMatchObject({ met: false })
        expect(await service.countOpenProposals(A)).toBe(1)
        expect(await service.countOpenProposals(B)).toBe(0)
        await expect(
          service.recordOutcome(ids[0], A, { label: "guess" } as never)
        ).rejects.toMatchObject({ status: 400 })

        const proposal = r3.learning!
        await expect(
          service.decideProposal(
            proposal.id,
            A,
            { decision: "accepted" },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.decideProposal(
            proposal.id,
            A,
            { decision: "rejected", decision_ref: "nope" },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.decideProposal(
            proposal.id,
            A,
            { decision: "maybe" as never },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.decideProposal(
            proposal.id,
            A,
            { decision: "rejected" },
            agent
          )
        ).rejects.toMatchObject({ status: 403 })
        await expect(
          service.decideProposal(
            proposal.id,
            B,
            { decision: "rejected" },
            admin
          )
        ).rejects.toMatchObject({ status: 404 })
        await expect(
          service.decideProposal("bad id!", A, { decision: "rejected" }, admin)
        ).rejects.toMatchObject({ status: 404 })
        const decided = await service.decideProposal(
          proposal.id,
          A,
          { decision: "accepted", decision_ref: "D-061" },
          admin
        )
        expect(decided).toMatchObject({
          proposal_status: "accepted",
          decided_by: "user_1",
          decision_ref: "D-061",
        })
        await expect(
          service.decideProposal(
            proposal.id,
            A,
            { decision: "rejected" },
            admin
          )
        ).rejects.toMatchObject({ code: "proposal_not_open", status: 409 })
        expect(
          (await service.listLearning(A, { proposal_status: "accepted" })).count
        ).toBe(1)
        expect((await service.listLearning(B)).count).toBe(0)
        await expect(
          service.listLearning(A, { proposal_status: "x" as never })
        ).rejects.toMatchObject({ status: 400 })
      })
    })

    describe("operating cycles", () => {
      const claim = (key: string, store = A) =>
        service.claimCycle(
          { store_id: store, kind: "manual", idempotency_key: key, ...limits },
          admin
        )

      it("allow one running cycle per store, even under concurrent claims", async () => {
        const results = await Promise.allSettled(
          Array.from({ length: 10 }, (_, i) => claim(`c${i}`))
        )
        const ok = results.filter((r) => r.status === "fulfilled")
        expect(ok).toHaveLength(1)
        for (const r of results.filter(
          (x) => x.status === "rejected"
        ) as PromiseRejectedResult[]) {
          expect(r.reason).toMatchObject({ code: "cycle_running", status: 409 })
        }
        expect((await claim("other-store", B)).created).toBe(true)
        const running = (ok[0] as PromiseFulfilledResult<any>).value.cycle
        const done = await service.finishCycle(running.id, A, {
          status: "completed",
          stop_reason: null,
          steps_done: 6,
          log: [],
        })
        expect(done).toMatchObject({ status: "completed", steps_done: 6 })
        expect((await claim("after")).created).toBe(true)
      })

      it("are idempotent per key and store-scoped", async () => {
        const first = await claim("same")
        expect(await claim("same")).toEqual({
          cycle: first.cycle,
          created: false,
          stale: [],
        })
        await expect(service.getCycle(first.cycle.id, B)).rejects.toMatchObject(
          { status: 404 }
        )
        expect((await service.listCycles(B)).count).toBe(0)
        expect(
          (
            await service
              .finishCycle(first.cycle.id, B, {
                status: "paused",
                stop_reason: "paused",
                steps_done: 0,
                log: [],
              })
              .catch((e) => e)
          ).status
        ).toBe(404)
      })

      it("dead-letter a stale running cycle when the next one is claimed", async () => {
        const first = await claim("s1")
        await sql(
          `update "operating_cycle" set "started_at" = now() - interval '10 minutes' where "id" = ?`,
          [first.cycle.id]
        )
        const next = await claim("s2")
        expect(next.created).toBe(true)
        expect(next.stale.map((c) => [c.id, c.status, c.error_code])).toEqual([
          [first.cycle.id, "dead_lettered", "stale_running_cycle"],
        ])
      })

      it("dead-letter and link the exception; finished cycles do not change", async () => {
        const c = (await claim("d1")).cycle
        const log = [
          {
            step: "agent:fulfilment_monitor",
            status: "done" as const,
            code: "ok",
            at: "x",
          },
        ]
        const dead = await service.deadLetterCycle(c.id, A, "Bad Code", log)
        expect(dead).toMatchObject({
          status: "dead_lettered",
          error_code: "step_failed",
          stop_reason: "error",
        })
        expect(dead.step_log).toEqual(log)
        await service.linkCycleException(c.id, A, "exc_1")
        await service.linkCycleException(c.id, A, "exc_2")
        expect((await service.getCycle(c.id, A)).exception_id).toBe("exc_1")
        const again = await service.finishCycle(c.id, A, {
          status: "completed",
          stop_reason: null,
          steps_done: 9,
          log: [],
        })
        expect(again.status).toBe("dead_lettered")
        expect(
          (await service.deadLetterCycle(c.id, A, "x", [])).error_code
        ).toBe("step_failed")
        expect(
          (await service.cycleLogsSince(A, new Date(Date.now() - 60_000)))[0]
        ).toEqual(log)
        expect(
          (await service.listCycles(A, { status: "dead_lettered" })).count
        ).toBe(1)
      })

      it("hold a lease only while running and within runtime plus grace (review L2)", async () => {
        const c = (await claim("l1")).cycle
        expect(await service.holdsLease(c.id, A)).toBe(true)
        expect(await service.holdsLease(c.id, B)).toBe(false)
        await sql(
          `update "operating_cycle" set "started_at" = now() - interval '10 minutes' where "id" = ?`,
          [c.id]
        )
        expect(await service.holdsLease(c.id, A)).toBe(false)
        await sql(
          `update "operating_cycle" set "started_at" = now() where "id" = ?`,
          [c.id]
        )
        await service.finishCycle(c.id, A, {
          status: "completed",
          stop_reason: null,
          steps_done: 0,
          log: [],
        })
        expect(await service.holdsLease(c.id, A)).toBe(false)
      })

      it("validate claims", async () => {
        await expect(
          service.claimCycle(
            {
              store_id: A,
              kind: "manual",
              idempotency_key: "v",
              max_steps: 0,
              max_runtime_ms: 1000,
            },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.claimCycle(
            {
              store_id: A,
              kind: "other" as never,
              idempotency_key: "v",
              ...limits,
            },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.claimCycle(
            {
              store_id: A,
              kind: "manual",
              idempotency_key: "bad key!",
              ...limits,
            },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.claimCycle(
            { store_id: "", kind: "manual", idempotency_key: "v", ...limits },
            admin
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.claimCycle(
            { store_id: A, kind: "manual", idempotency_key: "v", ...limits },
            { type: "robot", id: "x" } as never
          )
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.finishCycle("x", A, { status: "dead_lettered" } as never)
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.listCycles(A, { status: "x" as never })
        ).rejects.toMatchObject({ status: 400 })
      })
    })

    describe("reports and guards", () => {
      it("store reports idempotently per key and list headers without bodies", async () => {
        const period = {
          start: new Date("2026-12-10T00:00:00Z"),
          end: new Date("2026-12-11T00:00:00Z"),
        }
        const input = {
          store_id: A,
          kind: "daily" as const,
          period,
          idempotency_key: "job:daily:2026-12-10",
          body: { x: 1 },
        }
        const a = await service.saveReport(input, system)
        const b = await service.saveReport({ ...input, body: { x: 2 } }, system)
        expect(a.created).toBe(true)
        expect(b).toMatchObject({
          created: false,
          report: { id: a.report.id, body: { x: 1 } },
        })
        const list = await service.listReports(A, { kind: "daily" })
        expect(list.count).toBe(1)
        expect(list.reports[0]).not.toHaveProperty("body")
        expect((await service.getReport(a.report.id, A)).body).toEqual({ x: 1 })
        await expect(service.getReport(a.report.id, B)).rejects.toMatchObject({
          status: 404,
        })
        await expect(service.getReport("bad id!", A)).rejects.toMatchObject({
          status: 404,
        })
        await expect(
          service.saveReport({ ...input, kind: "hourly" as never }, system)
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.saveReport({ ...input, idempotency_key: "" }, system)
        ).rejects.toMatchObject({ status: 400 })
        await expect(
          service.listReports(A, { kind: "x" as never })
        ).rejects.toMatchObject({ status: 400 })
      })

      it("refuses generated writers, so records change only through the methods", async () => {
        await expect(
          service.createBusinessDecisions({} as never)
        ).rejects.toMatchObject({ code: "write_forbidden" })
        await expect(
          service.updateOperatingCycles({} as never)
        ).rejects.toMatchObject({ code: "write_forbidden" })
        await expect(
          service.deleteLearningRecords([] as never)
        ).rejects.toMatchObject({ code: "write_forbidden" })
        await expect(
          service.createBusinessObjectives({} as never)
        ).rejects.toMatchObject({ code: "write_forbidden" })
        await expect(
          service.softDeleteBusinessReports([] as never)
        ).rejects.toMatchObject({ code: "write_forbidden" })
      })

      it("not-found reads", async () => {
        await expect(service.getDecision("bad id!", A)).rejects.toMatchObject({
          status: 404,
        })
        await expect(service.getCycle("bad id!", A)).rejects.toMatchObject({
          status: 404,
        })
        await expect(service.getDecision("bdec_none", A)).rejects.toMatchObject(
          { code: "decision_not_found" }
        )
      })
    })
  },
})
