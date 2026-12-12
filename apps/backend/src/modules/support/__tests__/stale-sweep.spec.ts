import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import KnowledgeItem from "../models/knowledge-item"
import SupportCase from "../models/support-case"
import SupportCaseEvent from "../models/support-case-event"
import SupportMessage from "../models/support-message"
import type SupportModuleService from "../service"
import type { SupportActor } from "../service"

jest.setTimeout(120000)

// B114-05: escalation timer (intake safety net) behaviour against a real database.
const A = "sc_store_a"
const B = "sc_store_b"
const admin: SupportActor = { type: "admin", id: "user_1" }
const sweeper: SupportActor = { type: "system", id: "support_intake_sweep" }

moduleIntegrationTestRunner<SupportModuleService>({
  moduleName: "support",
  resolve: "./src/modules/support",
  moduleModels: [SupportCase, SupportMessage, SupportCaseEvent, KnowledgeItem],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params) as Promise<any[]>
    const newCase = (store = A) =>
      service.createCase(
        store,
        { market: "nl", language: "en", channel: "email", body: "Help" },
        admin
      )
    const age = (id: string, minutes: number) =>
      sql(
        `update "support_case" set "created_at" = now() - (? || ' minutes')::interval where "id" = ?`,
        [String(minutes), id]
      )

    describe("escalateStaleNewCases", () => {
      it("escalates only `new` cases older than the threshold, across stores, as manual_review by the sweeper", async () => {
        const oldA = await newCase(A)
        const oldB = await newCase(B)
        const fresh = await newCase(A)
        await age(oldA.id, 10)
        await age(oldB.id, 10)
        await age(fresh.id, 1)
        const n = await service.escalateStaleNewCases(5 * 60_000, 100, sweeper)
        expect(n).toBe(2)
        for (const [store, id] of [
          [A, oldA.id],
          [B, oldB.id],
        ] as const) {
          const c = await service.getCase(store, id)
          expect(c.status).toBe("escalated")
          expect(c.escalation_reasons).toEqual(["manual_review"])
          expect(c.events.some((e) => e.actor_id === "support_intake_sweep")).toBe(
            true
          )
        }
        expect((await service.getCase(A, fresh.id)).status).toBe("new")
      })

      it("is idempotent: a second run escalates nothing and leaves other statuses alone", async () => {
        const c = await newCase()
        const closed = await newCase()
        await age(c.id, 10)
        await age(closed.id, 10)
        await sql(`update "support_case" set "status" = 'closed' where "id" = ?`, [
          closed.id,
        ])
        expect(await service.escalateStaleNewCases(60_000, 100, sweeper)).toBe(1)
        expect(await service.escalateStaleNewCases(60_000, 100, sweeper)).toBe(0)
        expect((await service.getCase(A, closed.id)).status).toBe("closed")
      })

      it("takes the oldest first and clamps the batch to between 1 and 500", async () => {
        const ids: string[] = []
        for (let i = 0; i < 3; i++) {
          const c = await newCase()
          await age(c.id, 10 + i * 10)
          ids.push(c.id)
        }
        // limit 0 is clamped to 1: exactly the oldest case (ids[2]).
        expect(await service.escalateStaleNewCases(60_000, 0, sweeper)).toBe(1)
        expect((await service.getCase(A, ids[2])).status).toBe("escalated")
        expect((await service.getCase(A, ids[1])).status).toBe("new")
        expect((await service.getCase(A, ids[0])).status).toBe("new")
        // a huge limit is clamped, not an error, and picks up the rest.
        expect(await service.escalateStaleNewCases(60_000, 10_000, sweeper)).toBe(2)
      })

      it("one case that cannot be escalated does not stop the others", async () => {
        const a = await newCase()
        const b = await newCase()
        await age(a.id, 20)
        await age(b.id, 10)
        // A trigger makes the database refuse any update of case `a`.
        await sql(
          `create function ac_test_block() returns trigger as $$ begin raise exception 'blocked'; end $$ language plpgsql`
        )
        await sql(
          `create trigger ac_test_block before update on "support_case" for each row when (old."id" = '${a.id}') execute function ac_test_block()`
        )
        expect(await service.escalateStaleNewCases(60_000, 100, sweeper)).toBe(1)
        await sql(`drop trigger ac_test_block on "support_case"`)
        expect((await service.getCase(A, a.id)).status).toBe("new")
        expect((await service.getCase(A, b.id)).status).toBe("escalated")
        // the failed one is retried by the next sweep
        expect(await service.escalateStaleNewCases(60_000, 100, sweeper)).toBe(1)
      })
    })
  },
})
