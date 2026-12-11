import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Migration20261211182650 } from "../migrations/Migration20261211182650"
import OrderOps from "../models/order-ops"
import OrderOpsJobLease from "../models/order-ops-job-lease"
import OrderOpsNotice from "../models/order-ops-notice"
import OrderOpsProcessedEvent from "../models/order-ops-processed-event"
import OrderOpsTransition from "../models/order-ops-transition"
import OrderOpsModuleService, { noticeDedupeKey } from "../service"

jest.setTimeout(120000)

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number; message: string }
  }
  throw new Error("did not throw")
}
const system = { type: "system" as const, id: "order_ops" }
const admin = { type: "admin" as const, id: "user_1" }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

moduleIntegrationTestRunner<OrderOpsModuleService>({
  moduleName: "order_ops",
  resolve: "./src/modules/order-ops",
  moduleModels: [
    OrderOps,
    OrderOpsTransition,
    OrderOpsProcessedEvent,
    OrderOpsNotice,
    OrderOpsJobLease,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)
    const ensure = (
      order_id: string,
      store_id = "sc_a",
      event?: { event_id: string; consumer: string }
    ) => service.ensure({ order_id, store_id, actor: system, event })

    it("disables the generated writers", async () => {
      for (const n of [
        "createOrderOps",
        "updateOrderOps",
        "deleteOrderOps",
        "createOrderOpsTransitions",
        "updateOrderOpsNotices",
        "createOrderOpsProcessedEvents",
        "softDeleteOrderOpsJobLeases",
      ])
        expect((await failure((service as any)[n]({}))).code).toBe(
          "write_forbidden"
        )
    })

    it("validates input and refuses a reused event id for another order", async () => {
      const bad: (() => Promise<unknown>)[] = [
        () =>
          service.ensure({
            order_id: "order_v1",
            store_id: "sc_a",
            actor: { type: "robot", id: "x" } as never,
          }),
        () =>
          service.ensure({
            order_id: "order_v1",
            store_id: "sc_a",
            actor: undefined as never,
          }),
        () =>
          service.ensure({
            order_id: 7 as never,
            store_id: "sc_a",
            actor: system,
          }),
        () =>
          service.acquire({ order_id: "order_v1", owner: "w", lease_ms: 0 }),
        () =>
          service.acquire({ order_id: "order_v1", owner: "w", lease_ms: 1.5 }),
        () => service.ensureNotices("x" as never),
        () =>
          service.ensureNotices(
            Array.from({ length: 201 }, () => ({}) as never)
          ),
        () =>
          service.transition({
            order_id: "order_v1",
            expected_from: "received",
            path: "x" as never,
            actor: system,
            reason_code: "x",
          }),
        () =>
          service.transition({
            order_id: "order_v1",
            expected_from: "received",
            path: ["payment_pending"],
            actor: system,
            reason_code: "x",
            evidence_ref: "bad ref!",
          }),
      ]
      for (const call of bad)
        expect((await failure(Promise.resolve().then(call))).code).toBe(
          "invalid_request"
        )
      await ensure("order_v2", "sc_a", {
        event_id: "evt_shared",
        consumer: "order_ops",
      })
      expect(
        (
          await failure(
            ensure("order_v3", "sc_a", {
              event_id: "evt_shared",
              consumer: "order_ops",
            })
          )
        ).code
      ).toBe("not_found")
      // Bounded paging and reads tolerate odd numbers.
      expect(
        (
          await service.list(
            { store_id: "sc_a" },
            { limit: Number.NaN, offset: -5 }
          )
        ).order_ops.length
      ).toBeGreaterThan(0)
      expect(Array.isArray(await service.listDue({ limit: Number.NaN }))).toBe(
        true
      )
      expect(Array.isArray(await service.listDue())).toBe(true)
      expect(Array.isArray(await service.listDueNotices())).toBe(true)
      expect(Array.isArray(await service.listExpiredNotices())).toBe(true)
    })

    describe("creation and event dedupe", () => {
      it("creates one row per order, idempotently, also under concurrent calls", async () => {
        const results = await Promise.all(
          Array.from({ length: 8 }, () => ensure("order_c1"))
        )
        expect(results.filter((r) => r.created)).toHaveLength(1)
        expect(new Set(results.map((r) => r.order_ops.id)).size).toBe(1)
        expect(results[0].order_ops).toMatchObject({
          status: "received",
          store_id: "sc_a",
          attempts: 0,
        })
        const [{ count }] = await sql(
          `select count(*)::int as count from order_ops_transition where order_id = 'order_c1'`
        )
        expect(count).toBe(1)
      })

      it("records the processed event with the creation; a redelivery is a duplicate", async () => {
        const e = { event_id: "evt_1", consumer: "order_ops" }
        expect(await ensure("order_c2", "sc_a", e)).toMatchObject({
          created: true,
          duplicate_event: false,
        })
        expect(await ensure("order_c2", "sc_a", e)).toMatchObject({
          created: false,
          duplicate_event: true,
        })
        expect(
          await ensure("order_c2", "sc_a", {
            event_id: "evt_2",
            consumer: "order_ops",
          })
        ).toMatchObject({
          created: false,
          duplicate_event: false,
        })
      })

      it("rolls back the marker when the creation fails, so the redelivery is processed", async () => {
        await expect(
          service.ensure({
            order_id: "order_c3",
            store_id: "bad id!",
            actor: system,
            event: { event_id: "evt_3", consumer: "order_ops" },
          })
        ).rejects.toMatchObject({ code: "invalid_request" })
        const [{ count }] = await sql(
          `select count(*)::int as count from order_ops_processed_event where event_id = 'evt_3'`
        )
        expect(count).toBe(0)
      })

      it("schedules an existing order from an event once, ignores unknown orders without a marker", async () => {
        await ensure("order_c4")
        await sql(
          `update order_ops set next_attempt_at = null where order_id = 'order_c4'`
        )
        const input = {
          order_id: "order_c4",
          event_id: "evt_4",
          consumer: "order_ops",
        }
        expect(await service.scheduleFromEvent(input)).toEqual({
          found: true,
          duplicate: false,
        })
        expect(await service.scheduleFromEvent(input)).toEqual({
          found: true,
          duplicate: true,
        })
        expect(
          (await service.get("order_c4", "sc_a")).next_attempt_at
        ).not.toBeNull()
        expect(
          await service.scheduleFromEvent({
            ...input,
            order_id: "order_none",
            event_id: "evt_5",
          })
        ).toEqual({
          found: false,
          duplicate: false,
        })
        const [{ count }] = await sql(
          `select count(*)::int as count from order_ops_processed_event where event_id = 'evt_5'`
        )
        expect(count).toBe(0)
      })
    })

    describe("leases and transitions", () => {
      it("gives the lease to one worker at a time and back after expiry", async () => {
        await ensure("order_l1")
        const got = await Promise.all(
          Array.from({ length: 6 }, (_, i) =>
            service.acquire({
              order_id: "order_l1",
              owner: `w${i}`,
              lease_ms: 300,
            })
          )
        )
        expect(got.filter(Boolean)).toHaveLength(1)
        const holder = got.find(Boolean)!.lease_owner!
        expect(
          await service.acquire({
            order_id: "order_l1",
            owner: holder,
            lease_ms: 300,
          })
        ).not.toBeNull()
        await sleep(400)
        expect(
          await service.acquire({
            order_id: "order_l1",
            owner: "late",
            lease_ms: 300,
          })
        ).not.toBeNull()
        expect(
          await service.release({ order_id: "order_l1", owner: holder })
        ).toBeNull()
        const r = await service.release({
          order_id: "order_l1",
          owner: "late",
          wait: {
            reason: "payment_not_captured",
            next_attempt_at: null,
            count: true,
            status: "received",
          },
        })
        expect(r).toMatchObject({
          lease_owner: null,
          attempts: 1,
          last_reason: "payment_not_captured",
          next_attempt_at: null,
        })
      })

      it("drops a worker's wait when an admin moved the order meanwhile", async () => {
        await ensure("order_l2")
        await service.acquire({
          order_id: "order_l2",
          owner: "w",
          lease_ms: 60_000,
        })
        // An admin transition needs no lease.
        await service.transition({
          order_id: "order_l2",
          expected_from: "received",
          path: ["cancellation_requested"],
          actor: admin,
          reason_code: "admin_cancel",
        })
        const before = await service.get("order_l2", "sc_a")
        const r = await service.release({
          order_id: "order_l2",
          owner: "w",
          wait: {
            reason: "payment_not_captured",
            next_attempt_at: new Date(Date.now() + 3_600_000),
            count: true,
            status: "received",
          },
        })
        expect(r).toMatchObject({
          status: "cancellation_requested",
          lease_owner: null,
          attempts: before!.attempts,
          last_reason: before!.last_reason,
          next_attempt_at: before!.next_attempt_at,
        })
        await expect(
          service.release({
            order_id: "order_l2",
            owner: "w",
            wait: {
              reason: "x",
              next_attempt_at: null,
              count: false,
              status: "bogus" as never,
            },
          })
        ).rejects.toMatchObject({ code: "invalid_request" })
      })

      it("checks the frozen table, the expected status, the lease and admin-only steps", async () => {
        await ensure("order_t1")
        const t = (over: Record<string, unknown>) =>
          service.transition({
            order_id: "order_t1",
            expected_from: "received",
            path: ["payment_pending"],
            actor: system,
            reason_code: "x",
            ...over,
          } as any)
        expect((await failure(t({ path: ["routed"] }))).code).toBe(
          "invalid_transition"
        )
        expect((await failure(t({ expected_from: "routed" }))).code).toBe(
          "state_changed"
        )
        expect((await failure(t({ owner: "nobody" }))).code).toBe("lease_lost")
        expect((await failure(t({ path: [] }))).code).toBe("invalid_request")
        expect((await failure(t({ reason_code: "Bad Reason" }))).code).toBe(
          "invalid_request"
        )
        expect((await failure(t({ store_id: "sc_b" }))).code).toBe("not_found")
        // An invalid later step of a path writes nothing at all.
        expect(
          (await failure(t({ path: ["payment_pending", "routed"] }))).code
        ).toBe("invalid_transition")
        expect(
          (await service.history("order_t1", "sc_a")).transitions
        ).toHaveLength(1)
        expect((await service.get("order_t1", "sc_a")).status).toBe("received")
        const row = await t({
          path: ["payment_pending", "payment_verified", "eligibility_pending"],
          evidence_ref: "pay_1",
        })
        expect(row).toMatchObject({
          status: "eligibility_pending",
          attempts: 0,
          last_reason: "x",
        })
        const h = await service.history("order_t1", "sc_a")
        expect(h.transitions.map((x) => `${x.from}>${x.to}`)).toEqual([
          "null>received",
          "received>payment_pending",
          "payment_pending>payment_verified",
          "payment_verified>eligibility_pending",
        ])
        expect(
          new Set(h.transitions.slice(1).map((x) => x.at.getTime())).size
        ).toBe(1)
        expect(h.transitions[1]).toMatchObject({
          actor_type: "system",
          evidence_ref: "pay_1",
        })
      })

      it("records the state on entering a side state and lets only an admin return to exactly it", async () => {
        await ensure("order_t2")
        await service
          .transition({
            order_id: "order_t2",
            expected_from: "received",
            path: [
              "payment_pending",
              "payment_verified",
              "eligibility_pending",
              "ready_for_routing",
              "routed",
            ],
            actor: system,
            reason_code: "x",
          })
          .catch((e) => e)
        // path is bounded to 4 steps
        await service.transition({
          order_id: "order_t2",
          expected_from: "received",
          path: [
            "payment_pending",
            "payment_verified",
            "eligibility_pending",
            "ready_for_routing",
          ],
          actor: system,
          reason_code: "x",
        })
        const blocked = await service.transition({
          order_id: "order_t2",
          expected_from: "ready_for_routing",
          path: ["blocked_by_policy"],
          actor: system,
          reason_code: "governance_denied",
          next_attempt_at: null,
        })
        expect(blocked).toMatchObject({
          recorded_status: "ready_for_routing",
          next_attempt_at: null,
        })
        const back = {
          order_id: "order_t2",
          expected_from: "blocked_by_policy" as const,
          reason_code: "resumed_by_admin",
        }
        expect(
          (
            await failure(
              service.transition({
                ...back,
                path: ["ready_for_routing"],
                actor: system,
              })
            )
          ).code
        ).toBe("admin_required")
        expect(
          (
            await failure(
              service.transition({ ...back, path: ["routed"], actor: admin })
            )
          ).code
        ).toBe("invalid_transition")
        expect(
          await service.transition({
            ...back,
            path: ["ready_for_routing"],
            actor: admin,
            store_id: "sc_a",
          })
        ).toMatchObject({
          status: "ready_for_routing",
          recorded_status: null,
        })
      })

      it("keeps the transition history append-only", async () => {
        const m = new Migration20261211182650({} as never, {} as never)
        await m.up()
        for (const q of (m.getQueries() as unknown as string[]).filter((q) =>
          /trigger|function/i.test(q)
        ))
          await sql(q)
        await ensure("order_t3")
        await expect(
          sql(
            `update order_ops_transition set reason_code = 'x' where order_id = 'order_t3'`
          )
        ).rejects.toThrow(/append_only/)
        await expect(
          sql(`delete from order_ops_transition where order_id = 'order_t3'`)
        ).rejects.toThrow(/append_only/)
        await expect(sql(`truncate order_ops_transition`)).rejects.toThrow(
          /append_only: TRUNCATE is not allowed/
        )
        expect(
          (await service.history("order_t3", "sc_a")).transitions
        ).toHaveLength(1)
      })

      it("lists due orders (sweepable, due, lease free) and finds orders without a row", async () => {
        await ensure("order_d1")
        await ensure("order_d2")
        await ensure("order_d3")
        await sql(
          `update order_ops set next_attempt_at = now() + interval '1 hour' where order_id = 'order_d2'`
        )
        await service.acquire({
          order_id: "order_d3",
          owner: "w",
          lease_ms: 60_000,
        })
        const due = await service.listDue({ limit: 500 })
        expect(due).toContain("order_d1")
        expect(due).not.toContain("order_d2")
        expect(due).not.toContain("order_d3")
        expect(
          await service.missingOrderIds(["order_d1", "order_new", "order_new"])
        ).toEqual(["order_new"])
        expect(await service.missingOrderIds([])).toEqual([])
        expect(
          (
            await failure(
              service.missingOrderIds(
                Array.from({ length: 501 }, (_, i) => `o${i}`)
              )
            )
          ).code
        ).toBe("invalid_request")
      })
    })

    describe("store isolation", () => {
      it("hides and protects store A's rows from a store B scope", async () => {
        await ensure("order_s1", "sc_a")
        const [n] = await service.ensureNotices([
          {
            order_id: "order_s1",
            store_id: "sc_a",
            kind: "shipped",
            subject_ref: "order_s1",
          },
        ])
        expect((await failure(service.get("order_s1", "sc_b"))).status).toBe(
          404
        )
        expect(
          (await failure(service.history("order_s1", "sc_b"))).status
        ).toBe(404)
        expect((await failure(service.getNotice(n, "sc_b"))).status).toBe(404)
        expect(
          (
            await failure(
              service.requeueNotice({
                notice_id: n,
                store_id: "sc_b",
                actor: admin,
              })
            )
          ).status
        ).toBe(404)
        expect(
          (
            await failure(
              service.transition({
                order_id: "order_s1",
                store_id: "sc_b",
                expected_from: "received",
                path: ["payment_pending"],
                actor: admin,
                reason_code: "x",
              })
            )
          ).status
        ).toBe(404)
        expect(
          (await service.list({ store_id: "sc_b" })).order_ops.map(
            (r) => r.order_id
          )
        ).not.toContain("order_s1")
        expect(
          (
            await service.list(
              { store_id: "sc_a", status: "received" },
              { limit: 500 }
            )
          ).order_ops.map((r) => r.order_id)
        ).toContain("order_s1")
        expect(
          (
            await failure(
              service.list({ store_id: "sc_a", status: "nope" as never })
            )
          ).code
        ).toBe("invalid_request")
        expect((await service.get("order_s1", "sc_a")).status).toBe("received")
      })
    })

    describe("notices", () => {
      const input = (
        kind: "shipped" | "partially_shipped",
        subject_ref = "order_n1"
      ) => ({
        order_id: "order_n1",
        store_id: "sc_a",
        kind,
        subject_ref,
      })

      it("exists once per dedupe key", async () => {
        const a = await service.ensureNotices([
          input("shipped"),
          input("shipped"),
          input("partially_shipped", "shpm_1"),
        ])
        expect(a).toHaveLength(2)
        expect(await service.ensureNotices([input("shipped")])).toEqual([])
        expect(noticeDedupeKey(input("partially_shipped", "shpm_1"))).toBe(
          "order_n1:partially_shipped:shpm_1"
        )
        expect(
          (
            await failure(
              service.ensureNotices([
                { ...input("shipped"), kind: "lost" as never },
              ])
            )
          ).code
        ).toBe("invalid_request")
      })

      it("is claimed by exactly one of many concurrent senders and finished only by that attempt", async () => {
        const [id] = await service.ensureNotices([
          {
            order_id: "order_n2",
            store_id: "sc_a",
            kind: "delivered",
            subject_ref: "order_n2",
          },
        ])
        const claims = await Promise.all(
          Array.from({ length: 10 }, () =>
            service.claimNotice({ notice_id: id, lease_ms: 300 })
          )
        )
        const won = claims.filter(Boolean)
        expect(won).toHaveLength(1)
        expect(won[0]).toMatchObject({
          status: "sending",
          attempts: 1,
          governance_key: `notice:${id}:attempt:1`,
        })
        expect(
          await service.finishNotice({
            notice_id: id,
            attempt: 2,
            status: "sent",
            reason: "sent",
          })
        ).toBeNull()
        expect(
          await service.finishNotice({
            notice_id: id,
            attempt: 1,
            status: "sent",
            reason: "sent",
            expired: true,
          })
        ).toBeNull()
        const done = await service.finishNotice({
          notice_id: id,
          attempt: 1,
          status: "sent",
          reason: "sent",
          effect_mode: "simulation",
        })
        expect(done).toMatchObject({
          status: "sent",
          effect_mode: "simulation",
        })
        expect(done!.sent_at).not.toBeNull()
        expect(
          await service.claimNotice({ notice_id: id, lease_ms: 300 })
        ).toBeNull()
        expect(
          (
            await failure(
              service.finishNotice({
                notice_id: id,
                attempt: 1,
                status: "sending" as never,
                reason: "x",
              })
            )
          ).code
        ).toBe("invalid_request")
      })

      it("schedules retries, lists due and expired ones, and requeues only safe states", async () => {
        const [id] = await service.ensureNotices([
          {
            order_id: "order_n3",
            store_id: "sc_a",
            kind: "delivered",
            subject_ref: "order_n3",
          },
        ])
        expect(await service.listDueNotices({ order_id: "order_n3" })).toEqual([
          id,
        ])
        await service.claimNotice({ notice_id: id, lease_ms: 60_000 })
        const later = new Date(Date.now() + 3_600_000)
        expect(
          await service.finishNotice({
            notice_id: id,
            attempt: 1,
            status: "pending",
            reason: "econnrefused",
            next_attempt_at: later,
          })
        ).toMatchObject({
          status: "pending",
        })
        expect(await service.listDueNotices({ order_id: "order_n3" })).toEqual(
          []
        )
        await sql(
          `update order_ops_notice set next_attempt_at = now() where id = ?`,
          [id]
        )
        await service.claimNotice({ notice_id: id, lease_ms: 50 })
        await sleep(100)
        expect(
          (await service.listExpiredNotices({ limit: 500 })).map((n) => n.id)
        ).toContain(id)
        expect(
          await service.finishNotice({
            notice_id: id,
            attempt: 2,
            status: "uncertain",
            reason: "send_outcome_unknown",
            expired: true,
          })
        ).toMatchObject({
          status: "uncertain",
        })
        expect(
          (
            await failure(
              service.requeueNotice({
                notice_id: id,
                store_id: "sc_a",
                actor: admin,
              })
            )
          ).code
        ).toBe("invalid_state")
        expect(
          (
            await failure(
              service.requeueNotice({
                notice_id: id,
                store_id: "sc_a",
                actor: system,
              })
            )
          ).code
        ).toBe("admin_required")
        const [d] = await service.ensureNotices([
          {
            order_id: "order_n3",
            store_id: "sc_a",
            kind: "shipped",
            subject_ref: "order_n3",
          },
        ])
        expect(
          await service.requeueNotice({
            notice_id: d,
            store_id: "sc_a",
            actor: admin,
          })
        ).toMatchObject({ status: "pending" })
        await service.claimNotice({ notice_id: d, lease_ms: 60_000 })
        await service.finishNotice({
          notice_id: d,
          attempt: 1,
          status: "denied",
          reason: "level_0",
          approval_request_id: "apr_1",
        })
        expect(
          await service.requeueNotice({
            notice_id: d,
            store_id: "sc_a",
            actor: admin,
          })
        ).toMatchObject({
          status: "pending",
          approval_request_id: "apr_1",
          last_reason: "requeued_by_admin",
        })
      })
    })

    describe("job leases", () => {
      it("are exclusive until released or expired", async () => {
        const runs = await Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            service.acquireJobLease({
              name: "order_ops_sweep",
              owner: `w${i}`,
              ttl_ms: 300,
            })
          )
        )
        expect(runs.filter(Boolean)).toHaveLength(1)
        const owner = `w${runs.indexOf(true)}`
        await service.releaseJobLease({
          name: "order_ops_sweep",
          owner: "someone_else",
        })
        expect(
          await service.acquireJobLease({
            name: "order_ops_sweep",
            owner: "x",
            ttl_ms: 300,
          })
        ).toBe(false)
        await service.releaseJobLease({ name: "order_ops_sweep", owner })
        expect(
          await service.acquireJobLease({
            name: "order_ops_sweep",
            owner: "x",
            ttl_ms: 100,
          })
        ).toBe(true)
        await sleep(200)
        expect(
          await service.acquireJobLease({
            name: "order_ops_sweep",
            owner: "y",
            ttl_ms: 100,
          })
        ).toBe(true)
      })
    })
  },
})
