import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261211164430 } from "../migrations/Migration20261211164430"
import OpsException from "../models/ops-exception"
import OpsExceptionEvent from "../models/ops-exception-event"
import OpsExceptionModuleService from "../service"

jest.setTimeout(120000)

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}
const admin = { type: "admin" as const, id: "user_1" }
const system = { type: "system" as const, id: "job_test" }

moduleIntegrationTestRunner<OpsExceptionModuleService>({
  moduleName: "ops_exception",
  resolve: "./src/modules/ops-exception",
  moduleModels: [OpsException, OpsExceptionEvent],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)
    const input = (over: Record<string, unknown> = {}) => ({
      kind: "supplier_submission_uncertain" as const,
      severity: "medium" as const,
      store_id: "sc_a",
      order_id: "order_1",
      subject_type: "supplier_order",
      subject_id: "so_1",
      dedupe_key: "submission:so_1",
      reason_code: "timeout_after_send",
      evidence: { attempt: 1 },
      responsible_role: "operations",
      recommended_action: "check_supplier_portal",
      retry_eligible: true,
      approval_required: false,
      ...over,
    })

    it("generated writers are disabled", async () => {
      for (const n of [
        "createOpsExceptions",
        "updateOpsExceptions",
        "deleteOpsExceptions",
        "softDeleteOpsExceptions",
        "restoreOpsExceptions",
        "createOpsExceptionEvents",
        "updateOpsExceptionEvents",
        "deleteOpsExceptionEvents",
        "softDeleteOpsExceptionEvents",
        "restoreOpsExceptionEvents",
      ]) {
        expect((await failure((service as any)[n]({}))).code).toBe(
          "write_forbidden"
        )
      }
    })

    it("listOpenForOrder finds open shipment_after_cancel exceptions of an order in any store (IR-W2-131)", async () => {
      const conflict = (n: number, over: Record<string, unknown> = {}) =>
        input({
          kind: "cancellation_conflict",
          order_id: "order_hold",
          subject_id: `so_h${n}`,
          dedupe_key: `cancellation_conflict:so_h${n}:shipment_after_cancel`,
          reason_code: "shipment_after_cancel",
          retry_eligible: false,
          ...over,
        })
      const filter = {
        kind: "cancellation_conflict" as const,
        reason_code: "shipment_after_cancel",
      }
      const a = await service.open(conflict(1))
      const b = await service.open(conflict(2, { store_id: "sc_b" }))
      await service.open(
        conflict(3, { reason_code: "paid_order_cancel", dedupe_key: "pc:h3" })
      )
      await service.open(conflict(4, { order_id: "order_other" }))
      const open = await service.listOpenForOrder("order_hold", filter)
      expect(open.map((x) => x.id).sort()).toEqual([a.id, b.id].sort())
      const admin = { type: "admin" as const, id: "user_1" }
      await service.resolve(
        a.id,
        { store_id: "sc_a", note_code: "investigated" },
        admin
      )
      await service.dismiss(
        b.id,
        { store_id: "sc_b", note_code: "duplicate" },
        admin
      )
      expect(await service.listOpenForOrder("order_hold", filter)).toEqual([])
      expect(await service.listOpenForOrder("", filter)).toEqual([])
    })

    it("open is idempotent on dedupe_key while open", async () => {
      const a = await service.open(input())
      expect(a).toMatchObject({
        created: true,
        exception: { status: "open", attempts: 0, max_attempts: 3 },
      })
      const b = await service.open(input({ severity: "high" }))
      expect(b).toMatchObject({ id: a.id, created: false })
      const got = await service.getException(a.id, "sc_a")
      expect(got.events.map((e) => e.action)).toEqual(["opened"])
      expect(got.events[0]).toMatchObject({
        actor_type: "system",
        actor_id: "exception_port",
      })
    })

    it("concurrent opens create exactly one exception", async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, () => service.open(input()))
      )
      expect(results.filter((r) => r.created)).toHaveLength(1)
      expect(new Set(results.map((r) => r.id)).size).toBe(1)
      const [{ n }] = await sql(`select count(*)::int as n from ops_exception`)
      const [{ e }] = await sql(
        `select count(*)::int as e from ops_exception_event`
      )
      expect([n, e]).toEqual([1, 1])
    })

    it("never hands one store another store's exception for the same dedupe_key", async () => {
      const a = await service.open(input())
      const b = await failure(service.open(input({ store_id: "sc_b" })))
      expect([b.code, b.status]).toEqual(["dedupe_key_store_mismatch", 409])
      expect((await service.list({ store_id: "sc_b" })).count).toBe(0)
      expect((await service.getException(a.id, "sc_a")).events).toHaveLength(1)
    })

    it("gives up with 409 when the conflicting exception keeps closing (bounded race retry)", async () => {
      await service.open(input())
      const spy = jest
        .spyOn(OpsExceptionModuleService.prototype as any, "findOpen")
        .mockResolvedValue(null)
      try {
        const e = await failure(service.open(input()))
        expect([e.code, e.status]).toEqual(["dedupe_retry_exhausted", 409])
        expect(spy).toHaveBeenCalledTimes(3)
      } finally {
        spy.mockRestore()
      }
      const [{ n }] = await sql(`select count(*)::int as n from ops_exception`)
      expect(n).toBe(1)
    })

    it("an approval-required exception is never dismissed and is resolved only with a resolution note (SEC-0915-08)", async () => {
      const { id } = await service.open(
        input({ kind: "operating_cycle_failed", approval_required: true })
      )
      const d = await failure(
        service.dismiss(
          id,
          { store_id: "sc_a", note_code: "accepted_risk" },
          admin
        )
      )
      expect([d.code, d.status]).toEqual(["approval_required", 403])
      const w = await failure(
        service.resolve(
          id,
          { store_id: "sc_a", note_code: "waiting_on_supplier" },
          admin
        )
      )
      expect([w.code, w.status]).toEqual(["resolution_note_required", 400])
      expect(
        (
          await failure(
            service.resolve(
              id,
              { store_id: "sc_a", note_code: "investigated" },
              system
            )
          )
        ).status
      ).toBe(403)
      const done = await service.resolve(
        id,
        { store_id: "sc_a", note_code: "investigated" },
        admin
      )
      expect(done.status).toBe("resolved")
    })

    it("a resolved problem that recurs opens a new exception", async () => {
      const a = await service.open(input())
      await service.resolve(
        a.id,
        { store_id: "sc_a", note_code: "fixed_upstream" },
        admin
      )
      const b = await service.open(input())
      expect(b.created).toBe(true)
      expect(b.id).not.toBe(a.id)
    })

    it("bounded retries escalate at max_attempts and never loop", async () => {
      const { id } = await service.open(input({ max_attempts: 2 }))
      const next = new Date(Date.now() + 60000)
      const one = await service.recordAttempt(
        id,
        { next_attempt_at: next },
        system
      )
      expect(one).toMatchObject({
        attempts: 1,
        retry_eligible: true,
        severity: "medium",
      })
      expect(one.next_attempt_at?.getTime()).toBe(next.getTime())
      const two = await service.recordAttempt(id, {}, system)
      expect(two).toMatchObject({
        attempts: 2,
        retry_eligible: false,
        severity: "high",
        next_attempt_at: null,
      })
      expect((await failure(service.recordAttempt(id, {}, system))).code).toBe(
        "retry_not_eligible"
      )
      const events = (await service.getException(id, "sc_a")).events.map(
        (e) => [e.action, e.note_code]
      )
      expect(events).toEqual([
        ["opened", null],
        ["retry", null],
        ["retry", null],
        ["escalated", "max_attempts_reached"],
      ])
    })

    it("concurrent attempts never exceed max_attempts", async () => {
      const { id } = await service.open(input({ max_attempts: 3 }))
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () => service.recordAttempt(id, {}, system))
      )
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3)
      const got = await service.getException(id, "sc_a")
      expect(got.attempts).toBe(3)
      expect(got.events.filter((e) => e.action === "escalated")).toHaveLength(1)
    })

    it("refuses attempts on non-retryable, closed or unknown exceptions and bad dates", async () => {
      const { id } = await service.open(input({ retry_eligible: false }))
      expect((await failure(service.recordAttempt(id, {}, system))).code).toBe(
        "retry_not_eligible"
      )
      const r = await service.open(input({ dedupe_key: "other" }))
      expect(
        (
          await failure(
            service.recordAttempt(r.id, { next_attempt_at: "nope" }, system)
          )
        ).code
      ).toBe("invalid_request")
      await service.dismiss(
        r.id,
        { store_id: "sc_a", note_code: "duplicate" },
        admin
      )
      expect(
        (await failure(service.recordAttempt(r.id, {}, system))).code
      ).toBe("exception_closed")
      expect(
        (await failure(service.recordAttempt("opsexc_missing", {}, system)))
          .status
      ).toBe(404)
      expect(
        (await failure(service.recordAttempt("", {}, system))).status
      ).toBe(404)
    })

    it("resolve and dismiss: admin only, store scoped, once", async () => {
      const { id } = await service.open(input())
      expect(
        (
          await failure(
            service.resolve(
              id,
              { store_id: "sc_a", note_code: "investigated" },
              system
            )
          )
        ).status
      ).toBe(403)
      expect(
        (
          await failure(
            service.dismiss(
              id,
              { store_id: "sc_a", note_code: "investigated" },
              { type: "agent", id: "a1" }
            )
          )
        ).status
      ).toBe(403)
      expect(
        (
          await failure(
            service.resolve(
              id,
              { store_id: "sc_b", note_code: "investigated" },
              admin
            )
          )
        ).status
      ).toBe(404)
      expect(
        (
          await failure(
            service.resolve(
              id,
              { store_id: "sc_a", note_code: "free text" },
              admin
            )
          )
        ).code
      ).toBe("invalid_request")
      const done = await service.resolve(
        id,
        { store_id: "sc_a", note_code: "investigated" },
        admin
      )
      expect(done.status).toBe("resolved")
      expect(done.resolved_at).toBeInstanceOf(Date)
      expect(
        (
          await failure(
            service.dismiss(
              id,
              { store_id: "sc_a", note_code: "investigated" },
              admin
            )
          )
        ).code
      ).toBe("exception_closed")
    })

    it("notes, list filters and store isolation", async () => {
      const a = await service.open(input())
      await service.open(
        input({
          dedupe_key: "k2",
          kind: "tracking_missing",
          severity: "low",
          order_id: "order_2",
        })
      )
      await service.open(input({ dedupe_key: "k3", store_id: "sc_b" }))
      const note = await service.addNote(
        a.id,
        { store_id: "sc_a", note_code: "waiting_on_supplier" },
        admin
      )
      expect(note).toMatchObject({
        action: "note",
        note_code: "waiting_on_supplier",
        actor_type: "admin",
      })
      expect(
        (
          await failure(
            service.addNote(
              a.id,
              { store_id: "sc_b", note_code: "investigated" },
              admin
            )
          )
        ).status
      ).toBe(404)
      expect((await service.list({ store_id: "sc_a" })).count).toBe(2)
      expect(
        (
          await service.list({ store_id: "sc_a", kind: "tracking_missing" })
        ).exceptions.map((x) => x.dedupe_key)
      ).toEqual(["k2"])
      expect(
        (
          await service.list({
            store_id: "sc_a",
            severity: "medium",
            status: "open",
            order_id: "order_1",
            limit: 1,
            offset: 0,
          })
        ).count
      ).toBe(1)
      expect((await failure(service.list({ store_id: "" }))).code).toBe(
        "invalid_request"
      )
      expect(
        (
          await failure(
            service.list({ store_id: "sc_a", status: "x" as never })
          )
        ).code
      ).toBe("invalid_request")
      expect((await failure(service.getException(a.id, "sc_b"))).status).toBe(
        404
      )
    })

    it("events are append-only at the database level", async () => {
      const m = new Migration20261211164430({} as never, {} as never)
      await m.up()
      for (const q of (m.getQueries() as unknown as string[]).filter((q) =>
        /trigger|function/i.test(q)
      ))
        await sql(q)
      const { id } = await service.open(input())
      await expect(
        sql(
          `update ops_exception_event set action = 'note' where exception_id = ?`,
          [id]
        )
      ).rejects.toThrow(/append_only/)
      await expect(
        sql(`delete from ops_exception_event where exception_id = ?`, [id])
      ).rejects.toThrow(/append_only/)
      await expect(sql(`truncate ops_exception_event`)).rejects.toThrow(
        /append_only/
      )
      await sql(
        `drop trigger if exists ops_exception_event_append_only on ops_exception_event`
      )
      await sql(
        `drop trigger if exists ops_exception_event_no_truncate on ops_exception_event`
      )
    })
  },
})
