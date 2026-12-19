import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import type { Authorization } from "../../../lib/ops/governance-port"
import type { RoutingResult } from "../../../lib/order-ops/routing"
import { SimulationSupplierOrderConnector } from "../../../lib/supplier-orders/simulation"
import { SupplierOrderError } from "../../../lib/supplier-orders/errors"
import { Migration20261211165614 } from "../migrations/Migration20261211165614"
import Shipment from "../models/shipment"
import ShipmentItem from "../models/shipment-item"
import ShipmentStatusEvent from "../models/shipment-status-event"
import SupplierOrder from "../models/supplier-order"
import SupplierOrderAuthorization from "../models/supplier-order-authorization"
import SupplierOrderItem from "../models/supplier-order-item"
import SupplierOrderSubmission from "../models/supplier-order-submission"
import SupplierOrderTransition from "../models/supplier-order-transition"
import type SupplierOrderModuleService from "../service"
import type { Actor } from "../service"

jest.setTimeout(120000)

const ADMIN: Actor = { type: "admin", id: "user_admin1" }
const WORKER: Actor = { type: "system", id: "supplier_order_submit" }
const ALLOW: Authorization = { decision: "allow", policy_version: "test-v1" }
const DENY: Authorization = {
  decision: "deny",
  policy_version: "test-v1",
  reasons: ["paused"],
}
const APPROVAL: Authorization = {
  decision: "require_approval",
  policy_version: "test-v1",
  reasons: ["level_3"],
  approval_request_id: "apr_1",
}

const routed = (
  groups: Array<[string, Array<[string, number, number]>]>
): RoutingResult => ({
  status: "routed",
  groups: groups.map(([supplier_id, lines]) => ({
    supplier_id,
    lines: lines.map(([order_line_id, quantity, unit]) => ({
      order_line_id,
      supplier_variant_ref: `REF-${order_line_id}`,
      quantity,
      expected_cost_minor: unit * quantity,
      currency: "eur",
    })),
  })),
})

const r0 = () => ({
  order_line_id: "line_a",
  supplier_variant_ref: "REF-line_a",
  quantity: 1,
  expected_cost_minor: 1,
  currency: "eur",
})

const ORDER_LINES = ["line_a", "line_b", "line_c"].map((l) => ({
  order_line_id: l,
  variant_id: `variant_${l}`,
}))

async function failure(p: Promise<unknown>): Promise<any> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error("did not throw")
}

moduleIntegrationTestRunner<SupplierOrderModuleService>({
  moduleName: "supplier_order",
  resolve: "./src/modules/supplier-order",
  moduleModels: [
    SupplierOrder,
    SupplierOrderItem,
    SupplierOrderTransition,
    SupplierOrderSubmission,
    SupplierOrderAuthorization,
    Shipment,
    ShipmentItem,
    ShipmentStatusEvent,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)

    const create = (
      over: Partial<
        Parameters<SupplierOrderModuleService["createFromRouting"]>[0]
      > = {}
    ) =>
      service.createFromRouting({
        order_id: "order_1",
        store_id: "store_a",
        destination_country: "NL",
        currency: "eur",
        routing: routed([
          [
            "sup_1",
            [
              ["line_a", 2, 500],
              ["line_b", 1, 300],
            ],
          ],
        ]),
        order_lines: ORDER_LINES,
        connectors: {
          sup_1: { id: "simulation", kind: "simulation" },
          sup_2: { id: "simulation", kind: "simulation" },
        },
        actor: ADMIN,
        ...over,
      })

    const one = async () => (await create()).supplier_orders[0]
    const claim = (id: string, store_id = "store_a", worker_id = "worker_1") =>
      service.claimSubmission({
        supplier_order_id: id,
        store_id,
        worker_id,
        actor: WORKER,
      })
    const status = async (id: string) =>
      (await service.getSupplierOrder(id, "store_a")).status
    const expireLeases = (id: string) =>
      sql(
        `update "supplier_order_submission" set "lease_until" = now() - interval '1 second' where "supplier_order_id" = ?`,
        [id]
      )
    const clearBackoff = (id: string) =>
      sql(
        `update "supplier_order" set "next_attempt_at" = now() - interval '1 second' where "id" = ?`,
        [id]
      )

    /** Claim, allow, send with the connector and record the outcome: the workflow in miniature. */
    async function attempt(
      id: string,
      connector: SimulationSupplierOrderConnector
    ) {
      const c = await claim(id)
      await service.markSent({
        submission_id: c.submission.id,
        store_id: "store_a",
        authorization: ALLOW,
        send_lease_ms: 60_000,
      })
      let outcome: any
      try {
        const ack = await connector.createOrder(c.request, {
          idempotency_key: c.order.idempotency_key,
          timeout_ms: 1000,
        })
        outcome = { kind: "accepted", ack }
      } catch (e) {
        const err = e as SupplierOrderError
        outcome =
          err.outcome === "rejected"
            ? { kind: "rejected", code: err.code }
            : err.outcome === "definitely_not_sent"
              ? { kind: "not_sent", code: err.code, retryable: err.retryable }
              : { kind: "uncertain", code: err.code }
      }
      return service.recordSubmissionOutcome({
        submission_id: c.submission.id,
        store_id: "store_a",
        outcome,
      })
    }

    describe("supplier_order storage", () => {
      it.each([
        "createSupplierOrders",
        "updateSupplierOrders",
        "deleteSupplierOrders",
        "createSupplierOrderSubmissions",
        "updateSupplierOrderSubmissions",
        "createShipments",
        "updateShipmentStatusEvents",
        "softDeleteSupplierOrderTransitions",
        "restoreShipmentItems",
        "createSupplierOrderAuthorizations",
      ])("%s throws write_forbidden", async (name) => {
        expect(await failure((service as any)[name]({}))).toMatchObject({
          code: "write_forbidden",
        })
      })

      describe("creation from routing", () => {
        it("creates a draft per supplier with items, a transition and a created event", async () => {
          const r = await create({
            routing: routed([
              ["sup_1", [["line_a", 2, 500]]],
              [
                "sup_2",
                [
                  ["line_b", 1, 300],
                  ["line_c", 3, 100],
                ],
              ],
            ]),
          })
          expect(r.created).toHaveLength(2)
          const [a, b] = r.supplier_orders
          expect(a).toMatchObject({
            order_id: "order_1",
            store_id: "store_a",
            supplier_id: "sup_1",
            status: "draft",
            connector_kind: "simulation",
            expected_cost_minor: 1000,
            currency: "eur",
            generation: 1,
            external_order_ref: null,
          })
          expect(a.idempotency_key).toBe(`so:${a.id}:v1`)
          expect(b.expected_cost_minor).toBe(600)
          const full = await service.getSupplierOrder(b.id, "store_a")
          expect(
            full.items.map((i) => [
              i.order_line_id,
              i.variant_id,
              i.quantity,
              i.expected_cost_minor,
            ])
          ).toEqual([
            ["line_b", "variant_line_b", 1, 300],
            ["line_c", "variant_line_c", 3, 300],
          ])
          expect(r.events.map((e) => e.type)).toEqual([
            "ac.supplier_order.created",
            "ac.supplier_order.created",
          ])
          expect(r.events[0]).toMatchObject({
            source: "supplier_order",
            store_id: "store_a",
            correlation_id: "order_1",
            idempotency_key: a.idempotency_key,
            entity: { order_id: "order_1", supplier_order_id: a.id },
          })
          const trace = await service.getTrace("order_1", "store_a")
          expect(trace.supplier_orders[0].transitions).toEqual([
            expect.objectContaining({
              from: null,
              to: "draft",
              actor_type: "admin",
              reason_code: "created_from_routing",
            }),
          ])
        })

        it("is idempotent per order and supplier, also under concurrency", async () => {
          const results = await Promise.all(
            Array.from({ length: 8 }, () => create())
          )
          const ids = new Set(results.map((r) => r.supplier_orders[0].id))
          expect(ids.size).toBe(1)
          expect(results.reduce((n, r) => n + r.created.length, 0)).toBe(1)
          const [{ count }] = await sql(
            `select count(*)::int as count from "supplier_order_item"`
          )
          expect(count).toBe(2)
        })

        it("refuses a re-route of a line to another supplier", async () => {
          await create()
          const e = await failure(
            create({ routing: routed([["sup_2", [["line_a", 2, 400]]]]) })
          )
          expect(e).toMatchObject({ code: "line_already_routed", status: 409 })
        })

        it("refuses a repeat whose lines differ from the live supplier order", async () => {
          await create()
          const fewer = await failure(
            create({ routing: routed([["sup_1", [["line_a", 2, 500]]]]) })
          )
          expect(fewer).toMatchObject({ code: "routing_changed", status: 409 })
          const qty = await failure(
            create({
              routing: routed([
                [
                  "sup_1",
                  [
                    ["line_a", 1, 500],
                    ["line_b", 1, 300],
                  ],
                ],
              ]),
            })
          )
          expect(qty).toMatchObject({ code: "routing_changed", status: 409 })
          const [{ count }] = await sql(
            `select count(*)::int as count from "supplier_order_item"`
          )
          expect(count).toBe(2)
        })

        it("refuses blocked routing, unknown lines, bad money, a missing connector and bad input", async () => {
          expect(
            await failure(
              create({ routing: { status: "blocked", reasons: [] } })
            )
          ).toMatchObject({ code: "routing_blocked" })
          expect(
            await failure(
              create({ routing: routed([["sup_1", [["line_x", 1, 1]]]]) })
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(
              create({ routing: routed([["sup_1", [["line_a", 1, 2 ** 31]]]]) })
            )
          ).toMatchObject({ code: "invalid_money" })
          expect(await failure(create({ connectors: {} }))).toMatchObject({
            code: "connector_unavailable",
          })
          expect(
            await failure(create({ destination_country: "nl" }))
          ).toMatchObject({ status: 400 })
          expect(await failure(create({ currency: "EUR" }))).toMatchObject({
            status: 400,
          })
          expect(
            await failure(create({ store_id: "bad store" }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(
              create({ actor: { type: "robot", id: "x" } as never })
            )
          ).toMatchObject({ status: 400 })
          const usd = routed([["sup_1", [["line_a", 1, 1]]]])
          ;(usd as any).groups[0].lines[0].currency = "usd"
          expect(await failure(create({ routing: usd }))).toMatchObject({
            status: 400,
          })
        })

        it("refuses malformed groups and a line owned by another supplier on reuse", async () => {
          const r = routed([["sup_1", [["line_a", 1, 1]]]])
          const g = (r as any).groups[0]
          for (const [mut, code] of [
            [() => (g.lines = []), "invalid_request"],
            [
              () => (g.lines = [{ ...r0(), supplier_variant_ref: "" }]),
              "invalid_request",
            ],
            [() => (g.lines = [{ ...r0(), quantity: 0 }]), "invalid_request"],
            [
              () => (g.lines = [{ ...r0(), quantity: 1001 }]),
              "invalid_request",
            ],
          ] as const) {
            const saved = g.lines
            mut()
            expect(await failure(create({ routing: r }))).toMatchObject({
              code,
              status: 400,
            })
            g.lines = saved
          }
          expect(
            await failure(create({ destination_country: undefined as never }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(create({ currency: undefined as never }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(create({ order_lines: undefined }))
          ).toMatchObject({ status: 400 })
          await create({
            routing: routed([
              ["sup_1", [["line_a", 2, 500]]],
              ["sup_2", [["line_b", 1, 300]]],
            ]),
          })
          expect(
            await failure(
              create({
                routing: routed([
                  [
                    "sup_1",
                    [
                      ["line_a", 2, 500],
                      ["line_b", 1, 300],
                    ],
                  ],
                ]),
              })
            )
          ).toMatchObject({ code: "line_already_routed", status: 409 })
        })

        it("does not let another store reuse or see the order", async () => {
          await create()
          expect(await failure(create({ store_id: "store_b" }))).toMatchObject({
            status: 404,
          })
        })
      })

      describe("claims", () => {
        it("20 concurrent claims: exactly one wins", async () => {
          const so = await one()
          const results = await Promise.allSettled(
            Array.from({ length: 20 }, (_, i) =>
              claim(so.id, "store_a", `worker_${i}`)
            )
          )
          const won = results.filter((r) => r.status === "fulfilled")
          const lost = results.filter(
            (r) => r.status === "rejected"
          ) as PromiseRejectedResult[]
          expect(won).toHaveLength(1)
          expect(lost).toHaveLength(19)
          for (const l of lost)
            expect(l.reason).toMatchObject({
              code: "claim_conflict",
              status: 409,
            })
          const subs = await sql(
            `select * from "supplier_order_submission" where "supplier_order_id" = ?`,
            [so.id]
          )
          expect(subs).toHaveLength(1)
          expect(subs[0]).toMatchObject({
            attempt: 1,
            state: "claimed",
            governance_key: `so:${so.id}:attempt:1`,
          })
          expect(await status(so.id)).toBe("submission_pending")
        })

        it("the database itself refuses a second live attempt", async () => {
          const so = await one()
          await claim(so.id)
          const e = await failure(
            sql(
              `insert into "supplier_order_submission" ("id", "supplier_order_id", "attempt", "state", "claimed_by", "claimed_at", "lease_until", "request_hash", "governance_key")
               values ('susub_x', ?, 9, 'sent', 'w', now(), now(), 'h', 'k')`,
              [so.id]
            )
          )
          expect(String(e.message)).toMatch(/duplicate key|unique/)
        })

        it("is store scoped and refuses other statuses", async () => {
          const so = await one()
          expect(await failure(claim(so.id, "store_b"))).toMatchObject({
            status: 404,
          })
          const r = await attempt(so.id, new SimulationSupplierOrderConnector())
          expect(r.order.status).toBe("accepted")
          expect(await failure(claim(so.id))).toMatchObject({
            code: "invalid_state",
          })
        })

        it("refuses a request that changed since an earlier attempt", async () => {
          const so = await one()
          const c = await claim(so.id)
          await service.recordGovernanceRefusal({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: APPROVAL,
          })
          await sql(
            `update "supplier_order_item" set "quantity" = 5 where "supplier_order_id" = ? and "order_line_id" = 'line_a'`,
            [so.id]
          )
          expect(await failure(claim(so.id))).toMatchObject({
            code: "request_changed",
          })
        })
      })

      describe("governance", () => {
        it("deny: attempt not_sent, order blocked_by_policy, answer stored, exception requested", async () => {
          const so = await one()
          const c = await claim(so.id)
          const r = await service.recordGovernanceRefusal({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: DENY,
          })
          expect(r.order.status).toBe("blocked_by_policy")
          expect(r.exceptions).toEqual([
            expect.objectContaining({
              kind: "governance_denied",
              supplier_order_id: so.id,
            }),
          ])
          const trace = (await service.getTrace("order_1", "store_a"))
            .supplier_orders[0]
          expect(trace.submissions[0]).toMatchObject({
            state: "not_sent",
            outcome_code: "governance_denied",
            sent_at: null,
          })
          expect(trace.authorizations[0]).toMatchObject({
            decision: "deny",
            reasons: ["paused"],
            policy_version: "test-v1",
          })
          expect(await failure(claim(so.id))).toMatchObject({
            code: "blocked_by_policy",
          })
          expect(
            await failure(
              service.resetBlocked({
                supplier_order_id: so.id,
                store_id: "store_a",
                actor: WORKER,
              })
            )
          ).toMatchObject({ status: 403 })
          const reset = await service.resetBlocked({
            supplier_order_id: so.id,
            store_id: "store_a",
            actor: ADMIN,
          })
          expect(reset.status).toBe("draft")
          const again = await claim(so.id)
          expect(again.submission).toMatchObject({
            attempt: 2,
            governance_key: `so:${so.id}:attempt:2`,
          })
          expect(
            await failure(
              service.resetBlocked({
                supplier_order_id: so.id,
                store_id: "store_a",
                actor: ADMIN,
              })
            )
          ).toMatchObject({ code: "invalid_state" })
        })

        it("require_approval: order awaiting_approval, next attempt is a new claim", async () => {
          const so = await one()
          const c = await claim(so.id)
          const r = await service.recordGovernanceRefusal({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: APPROVAL,
          })
          expect(r.order.status).toBe("awaiting_approval")
          expect(r.exceptions).toEqual([])
          const next = await claim(so.id)
          expect(next.submission.attempt).toBe(2)
          expect(await status(so.id)).toBe("submission_pending")
          const trace = (await service.getTrace("order_1", "store_a"))
            .supplier_orders[0]
          expect(trace.authorizations[0]).toMatchObject({
            decision: "require_approval",
            approval_request_id: "apr_1",
          })
        })

        it("markSent accepts only allow and only a live claim", async () => {
          const so = await one()
          const c = await claim(so.id)
          for (const authorization of [DENY, APPROVAL, undefined as never]) {
            expect(
              await failure(
                service.markSent({
                  submission_id: c.submission.id,
                  store_id: "store_a",
                  authorization,
                  send_lease_ms: 1000,
                })
              )
            ).toMatchObject({ code: "governance_denied", status: 403 })
          }
          expect(
            await failure(
              service.recordGovernanceRefusal({
                submission_id: c.submission.id,
                store_id: "store_a",
                authorization: ALLOW,
              })
            )
          ).toMatchObject({ status: 400 })
          await expireLeases(so.id)
          expect(
            await failure(
              service.markSent({
                submission_id: c.submission.id,
                store_id: "store_a",
                authorization: ALLOW,
                send_lease_ms: 1000,
              })
            )
          ).toMatchObject({ code: "claim_lost" })
          expect(
            await failure(
              service.markSent({
                submission_id: "susub_missing",
                store_id: "store_a",
                authorization: ALLOW,
                send_lease_ms: 1000,
              })
            )
          ).toMatchObject({ status: 404 })
        })
      })

      describe("outcomes", () => {
        it("accepted: external ref, confirmed cost, submitted and accepted events", async () => {
          const so = await one()
          const conn = new SimulationSupplierOrderConnector()
          const r = await attempt(so.id, conn)
          expect(r.order).toMatchObject({
            status: "accepted",
            confirmed_cost_minor: 1300,
          })
          expect(r.order.external_order_ref).toMatch(/^sim-/)
          expect(r.events.map((e) => e.type)).toEqual([
            "ac.supplier_order.accepted",
          ])
          expect(conn.sendCount(so.idempotency_key)).toBe(1)
        })

        it("rejected: order rejected with an exception; a new generation may follow", async () => {
          const so = await one()
          const conn = new SimulationSupplierOrderConnector({
            defaultScenario: "reject",
          })
          const r = await attempt(so.id, conn)
          expect(r.order.status).toBe("rejected")
          expect(r.exceptions).toEqual([
            expect.objectContaining({
              kind: "supplier_rejected",
              reason_code: "supplier_rejected",
            }),
          ])
          const again = await create()
          expect(again.created).toHaveLength(1)
          expect(again.supplier_orders[0]).toMatchObject({
            generation: 2,
            status: "draft",
          })
        })

        it("not_sent retryable: backoff, then attempts until exhausted (max 3), then manual intervention", async () => {
          const so = await one()
          const conn = new SimulationSupplierOrderConnector({
            defaultScenario: "timeout_before_send",
          })
          const r1 = await attempt(so.id, conn)
          expect(r1.order.status).toBe("submission_pending")
          expect(r1.order.next_attempt_at).toBeInstanceOf(Date)
          expect(await failure(claim(so.id))).toMatchObject({
            code: "retry_backoff",
          })
          await clearBackoff(so.id)
          await attempt(so.id, conn)
          await clearBackoff(so.id)
          const r3 = await attempt(so.id, conn)
          expect(r3.order.status).toBe("manual_intervention")
          expect(r3.exceptions).toEqual([
            expect.objectContaining({ reason_code: "retries_exhausted" }),
          ])
          expect(conn.orderCount()).toBe(0)
          const subs = await sql(
            `select "attempt", "state" from "supplier_order_submission" where "supplier_order_id" = ? order by 1`,
            [so.id]
          )
          expect(subs.map((s: any) => s.state)).toEqual([
            "not_sent",
            "not_sent",
            "not_sent",
          ])
        })

        it("claim refuses once three attempts were sent", async () => {
          const so = await one()
          const conn = new SimulationSupplierOrderConnector({
            defaultScenario: "timeout_before_send",
          })
          await attempt(so.id, conn)
          await clearBackoff(so.id)
          await attempt(so.id, conn)
          // Simulate a third sent attempt that ended not_sent without the outcome step's escalation.
          await sql(
            `insert into "supplier_order_submission" ("id", "supplier_order_id", "attempt", "state", "claimed_by", "claimed_at", "lease_until", "request_hash", "governance_key", "sent_at", "finished_at")
             select 'susub_manual', ?, 3, 'not_sent', 'w', now(), now(), "request_hash", 'k3', now(), now() from "supplier_order_submission" where "supplier_order_id" = ? limit 1`,
            [so.id, so.id]
          )
          await clearBackoff(so.id)
          const e = await failure(claim(so.id))
          expect(e).toMatchObject({ code: "retries_exhausted" })
          expect(e.exceptions).toEqual([
            expect.objectContaining({ kind: "supplier_submission_uncertain" }),
          ])
          expect(await status(so.id)).toBe("manual_intervention")
        })

        it("not_sent not retryable goes to manual intervention at once", async () => {
          const so = await one()
          const c = await claim(so.id)
          await service.markSent({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: ALLOW,
            send_lease_ms: 60_000,
          })
          const r = await service.recordSubmissionOutcome({
            submission_id: c.submission.id,
            store_id: "store_a",
            outcome: {
              kind: "not_sent",
              code: "invalid_request",
              retryable: false,
            },
          })
          expect(r.order.status).toBe("manual_intervention")
        })

        it.each(["timeout_after_accept", "invalid_response"] as const)(
          "%s: submission_uncertain and never sent again",
          async (scenario) => {
            const so = await one()
            const conn = new SimulationSupplierOrderConnector({
              defaultScenario: scenario,
            })
            const r = await attempt(so.id, conn)
            expect(r.order.status).toBe("submission_uncertain")
            expect(r.events.map((e) => e.type)).toEqual([
              "ac.supplier_order.uncertain",
            ])
            expect(await failure(claim(so.id))).toMatchObject({
              code: "invalid_state",
            })
            expect(conn.sendCount(so.idempotency_key)).toBe(1)
          }
        )

        it("an ack in another currency is treated as uncertain", async () => {
          const so = await one()
          const c = await claim(so.id)
          await service.markSent({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: ALLOW,
            send_lease_ms: 60_000,
          })
          const r = await service.recordSubmissionOutcome({
            submission_id: c.submission.id,
            store_id: "store_a",
            outcome: {
              kind: "accepted",
              ack: {
                external_order_ref: "R1",
                status: "accepted",
                confirmed_cost_minor: 1,
                currency: "usd",
                accepted_at: "2026-12-11T00:00:00Z",
              },
            },
          })
          expect(r.order.status).toBe("submission_uncertain")
          expect(
            (
              await service.recordSubmissionOutcome({
                submission_id: c.submission.id,
                store_id: "store_a",
                outcome: { kind: "rejected", code: "x" },
              })
            ).applied
          ).toBe(false)
          expect(
            await failure(
              service.recordSubmissionOutcome({
                submission_id: c.submission.id,
                store_id: "store_a",
                outcome: { kind: "weird" } as never,
              })
            )
          ).toMatchObject({ status: 400 })
        })
      })

      describe("claim conflicts the row lock cannot normally show (AG-015-11)", () => {
        // The claim runs under a row lock, so a second claimant is turned away
        // earlier. These two answers are the last line of defence if another
        // writer got an active submission in between: they must read as a
        // plain 409 claim_conflict and never create a second submission.
        const claimThrough = (
          id: string,
          intercept: (q: string) => Promise<unknown[]> | null
        ) =>
          (service as any).claimSubmission_(
            {
              supplier_order_id: id,
              store_id: "store_a",
              worker_id: "worker_1",
              actor: WORKER,
            },
            {
              transactionManager: {
                execute: (q: string, params: unknown[] = []) =>
                  intercept(q) ?? sql(q, params),
              },
            }
          )
        const submissions = async (id: string) =>
          (
            await sql(
              `select count(*)::int as n from "supplier_order_submission" where "supplier_order_id" = ?`,
              [id]
            )
          )[0].n

        it("a unique violation on the attempt number answers claim_conflict and stores nothing", async () => {
          const so = await one()
          const r = await claimThrough(so.id, (q) =>
            q.includes('insert into "supplier_order_submission"')
              ? Promise.reject(
                  Object.assign(new Error("dup"), { code: "23505" })
                )
              : null
          )
          expect(r.error).toMatchObject({ code: "claim_conflict", status: 409 })
          expect(await submissions(so.id)).toBe(0)
        })

        it("an insert that finds another active submission (no row returned) answers claim_conflict", async () => {
          const so = await one()
          const r = await claimThrough(so.id, (q) =>
            q.includes('insert into "supplier_order_submission"')
              ? Promise.resolve([])
              : null
          )
          expect(r.error).toMatchObject({ code: "claim_conflict", status: 409 })
          expect(await submissions(so.id)).toBe(0)
        })

        it("any other database error is not swallowed", async () => {
          const so = await one()
          await expect(
            claimThrough(so.id, (q) =>
              q.includes('insert into "supplier_order_submission"')
                ? Promise.reject(
                    Object.assign(new Error("disk"), { code: "53100" })
                  )
                : null
            )
          ).rejects.toThrow("disk")
        })
      })

      describe("crash safety", () => {
        it("a worker killed after `sent` never causes a second send", async () => {
          const so = await one()
          const conn = new SimulationSupplierOrderConnector()
          const c = await claim(so.id)
          await service.markSent({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: ALLOW,
            send_lease_ms: 60_000,
          })
          // The request reached the supplier, then the worker died before recording the outcome.
          await conn.createOrder(c.request, {
            idempotency_key: c.order.idempotency_key,
            timeout_ms: 1000,
          })
          // Within the lease nobody may claim.
          expect(await failure(claim(so.id))).toMatchObject({
            code: "claim_conflict",
          })
          await expireLeases(so.id)
          const e = await failure(claim(so.id, "store_a", "worker_2"))
          expect(e).toMatchObject({ code: "submission_uncertain" })
          expect(e.events.map((x: any) => x.type)).toEqual([
            "ac.supplier_order.uncertain",
          ])
          expect(await status(so.id)).toBe("submission_uncertain")
          expect(
            await failure(claim(so.id, "store_a", "worker_3"))
          ).toMatchObject({ code: "invalid_state" })
          expect(conn.sendCount(so.idempotency_key)).toBe(1)
          // Reconciliation finds the order by its key.
          const snapshot = await conn.getOrder({
            idempotency_key: so.idempotency_key,
          })
          const r = await service.recordReconciliation({
            supplier_order_id: so.id,
            store_id: "store_a",
            actor: ADMIN,
            result: { kind: "found", snapshot: snapshot! },
          })
          expect(r.order).toMatchObject({
            status: "accepted",
            external_order_ref: snapshot!.external_order_ref,
          })
          expect(conn.sendCount(so.idempotency_key)).toBe(1)
        })

        it("an expired claim that never sent also becomes uncertain (sweep), and a late ack still counts", async () => {
          const so = await one()
          const c = await claim(so.id)
          await service.markSent({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: ALLOW,
            send_lease_ms: 60_000,
          })
          await expireLeases(so.id)
          const swept = await service.sweepExpiredSubmissions({})
          expect(swept.swept).toEqual([so.id])
          expect(await status(so.id)).toBe("submission_uncertain")
          expect((await service.sweepExpiredSubmissions({})).swept).toEqual([])
          const late = await service.recordSubmissionOutcome({
            submission_id: c.submission.id,
            store_id: "store_a",
            outcome: {
              kind: "accepted",
              ack: {
                external_order_ref: "LATE-1",
                status: "accepted",
                confirmed_cost_minor: 1300,
                currency: "eur",
                accepted_at: "2026-12-11T00:00:00Z",
              },
            },
          })
          expect(late).toMatchObject({
            applied: true,
            order: { status: "accepted", external_order_ref: "LATE-1" },
          })
          const [sub] = await sql(
            `select "state", "outcome_code" from "supplier_order_submission" where "id" = ?`,
            [c.submission.id]
          )
          expect(sub).toEqual({
            state: "accepted",
            outcome_code: "late_supplier_ack",
          })
        })

        it("an expired claimed attempt is never reclaimed", async () => {
          const so = await one()
          await claim(so.id)
          await expireLeases(so.id)
          expect(
            await failure(claim(so.id, "store_a", "worker_2"))
          ).toMatchObject({ code: "submission_uncertain" })
          const subs = await sql(
            `select "state", "outcome_code" from "supplier_order_submission" where "supplier_order_id" = ?`,
            [so.id]
          )
          expect(subs).toEqual([
            { state: "uncertain", outcome_code: "lease_expired" },
          ])
        })
      })

      describe("dead-letter visibility (B127-03)", () => {
        const awaiting = {
          kind: "supplier_submission_uncertain",
          reason_code: "awaiting_reconciliation",
        }

        it("a supplier timeout after accept asks for an owner exception and is never sent again", async () => {
          const so = await one()
          const conn = new SimulationSupplierOrderConnector({
            defaultScenario: "timeout_after_accept",
          })
          const r = await attempt(so.id, conn)
          expect(r.order.status).toBe("submission_uncertain")
          expect(r.exceptions).toEqual([
            expect.objectContaining({ ...awaiting, supplier_order_id: so.id }),
          ])
          expect(
            await failure(claim(so.id, "store_a", "worker_2"))
          ).toMatchObject({ code: "invalid_state" })
          expect(conn.sendCount(so.idempotency_key)).toBe(1)
        })

        it("a crash after `sent` swept by the job asks for an owner exception", async () => {
          const so = await one()
          const c = await claim(so.id)
          await service.markSent({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: ALLOW,
            send_lease_ms: 60_000,
          })
          await expireLeases(so.id)
          const swept = await service.sweepExpiredSubmissions({})
          expect(swept.swept).toEqual([so.id])
          expect(swept.exceptions).toEqual([
            expect.objectContaining({ ...awaiting, supplier_order_id: so.id }),
          ])
        })

        it("a crash swept by the next claim asks for an owner exception", async () => {
          const so = await one()
          await claim(so.id)
          await expireLeases(so.id)
          const e = await failure(claim(so.id, "store_a", "worker_2"))
          expect(e).toMatchObject({ code: "submission_uncertain" })
          expect(e.exceptions).toEqual([
            expect.objectContaining({ ...awaiting, supplier_order_id: so.id }),
          ])
        })

        it("a crash swept before reconciliation asks for an owner exception", async () => {
          const so = await one()
          await claim(so.id)
          await expireLeases(so.id)
          const r = await service.sweepSupplierOrder({
            supplier_order_id: so.id,
            store_id: "store_a",
          })
          expect(r.swept).toBe(true)
          expect(r.exceptions).toEqual([
            expect.objectContaining({ ...awaiting, supplier_order_id: so.id }),
          ])
        })

        it("an accepted ack that can no longer be applied is not dropped silently", async () => {
          const so = await one()
          const c = await claim(so.id)
          await service.markSent({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: ALLOW,
            send_lease_ms: 60_000,
          })
          await expireLeases(so.id)
          await service.sweepExpiredSubmissions({})
          // Reconciliation answered before the ack came back: absent → rejected.
          await service.recordReconciliation({
            supplier_order_id: so.id,
            store_id: "store_a",
            actor: ADMIN,
            result: { kind: "absent" },
            settle_ms: 0,
          })
          const late = await service.recordSubmissionOutcome({
            submission_id: c.submission.id,
            store_id: "store_a",
            outcome: {
              kind: "accepted",
              ack: {
                external_order_ref: "LATE-2",
                status: "accepted",
                confirmed_cost_minor: 1300,
                currency: "eur",
                accepted_at: "2026-12-11T00:00:00Z",
              },
            },
          })
          expect(late.applied).toBe(false)
          expect(late.order.status).toBe("rejected")
          expect(late.exceptions).toEqual([
            expect.objectContaining({
              kind: "supplier_submission_uncertain",
              reason_code: "late_ack_not_applied",
              supplier_order_id: so.id,
            }),
          ])
        })

        it("a repeated record of the same accepted outcome asks for nothing", async () => {
          const so = await one()
          const c = await claim(so.id)
          await service.markSent({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: ALLOW,
            send_lease_ms: 60_000,
          })
          const ack = {
            external_order_ref: "R-SAME",
            status: "accepted" as const,
            confirmed_cost_minor: 1300,
            currency: "eur",
            accepted_at: "2026-12-11T00:00:00Z",
          }
          const rec = () =>
            service.recordSubmissionOutcome({
              submission_id: c.submission.id,
              store_id: "store_a",
              outcome: { kind: "accepted", ack },
            })
          expect((await rec()).applied).toBe(true)
          const again = await rec()
          expect(again).toMatchObject({ applied: false, exceptions: [] })
        })
      })

      describe("reconciliation", () => {
        const uncertain = async () => {
          const so = await one()
          await attempt(
            so.id,
            new SimulationSupplierOrderConnector({
              defaultScenario: "timeout_after_accept",
            })
          )
          return so
        }

        it("absent → rejected not_received, and a fresh supplier order may be created", async () => {
          const so = await uncertain()
          const r = await service.recordReconciliation({
            supplier_order_id: so.id,
            store_id: "store_a",
            actor: ADMIN,
            result: { kind: "absent" },
            settle_ms: 0,
          })
          expect(r.order.status).toBe("rejected")
          expect(r.events[0]).toMatchObject({
            type: "ac.supplier_order.rejected",
            payload: { reason_code: "not_received" },
          })
          expect((await create()).supplier_orders[0].generation).toBe(2)
        })

        it("found → accepted settles the uncertain attempt and returns what to confirm", async () => {
          const so = await uncertain()
          const r = await service.recordReconciliation({
            supplier_order_id: so.id,
            store_id: "store_a",
            actor: ADMIN,
            result: {
              kind: "found",
              snapshot: {
                external_order_ref: "SIM-FOUND-1",
                idempotency_key: so.idempotency_key,
                status: "accepted",
                confirmed_cost_minor: 1300,
                currency: "eur",
              },
            },
          })
          expect(r.order.status).toBe("accepted")
          expect(r.governance).toEqual({
            idempotency_key: `so:${so.id}:attempt:1`,
            status: "succeeded",
            amount_minor: 1300,
          })
          const [sub] = await sql(
            `select "state", "outcome_code" from "supplier_order_submission" where "supplier_order_id" = ?`,
            [so.id]
          )
          expect(sub).toEqual({
            state: "accepted",
            outcome_code: "reconciled_found",
          })
        })

        it("absent settles the attempt as failed for governance", async () => {
          const so = await uncertain()
          const r = await service.recordReconciliation({
            supplier_order_id: so.id,
            store_id: "store_a",
            actor: ADMIN,
            result: { kind: "absent" },
            settle_ms: 0,
          })
          expect(r.governance).toEqual({
            idempotency_key: `so:${so.id}:attempt:1`,
            status: "failed",
          })
        })

        it("a snapshot for another idempotency key is inconclusive", async () => {
          const so = await uncertain()
          const r = await service.recordReconciliation({
            supplier_order_id: so.id,
            store_id: "store_a",
            actor: ADMIN,
            result: {
              kind: "found",
              snapshot: {
                external_order_ref: "SIM-OTHER-1",
                idempotency_key: "so:suord_other:v1",
                status: "accepted",
                confirmed_cost_minor: 1300,
                currency: "eur",
              },
            },
          })
          expect(r.order.status).toBe("manual_intervention")
          expect(r.governance).toBeNull()
          const [t] = await sql(
            `select "evidence_ref" from "supplier_order_transition" where "supplier_order_id" = ? and "to_status" = 'manual_intervention'`,
            [so.id]
          )
          expect(t.evidence_ref).toBe("idempotency_key_mismatch")
        })

        it("absent is refused inside the settle window (409 reconcile_too_early)", async () => {
          const so = await uncertain()
          const absent = (settle_ms?: number) =>
            service.recordReconciliation({
              supplier_order_id: so.id,
              store_id: "store_a",
              actor: ADMIN,
              result: { kind: "absent" },
              settle_ms,
            })
          expect(await failure(absent())).toMatchObject({
            code: "reconcile_too_early",
            status: 409,
          })
          expect(await failure(absent(60_000))).toMatchObject({
            code: "reconcile_too_early",
          })
          expect(await status(so.id)).toBe("submission_uncertain")
          await sql(
            `update "supplier_order_submission" set "sent_at" = now() - interval '16 minutes' where "supplier_order_id" = ?`,
            [so.id]
          )
          expect((await absent()).order.status).toBe("rejected")
        })

        it("sweeps one order under its own lock and store", async () => {
          const so = await one()
          const other = (await create({ order_id: "order_2" }))
            .supplier_orders[0]
          await claim(so.id)
          await claim(other.id)
          await expireLeases(so.id)
          await expireLeases(other.id)
          expect(
            await failure(
              service.sweepSupplierOrder({
                supplier_order_id: so.id,
                store_id: "store_b",
              })
            )
          ).toMatchObject({ status: 404 })
          const r = await service.sweepSupplierOrder({
            supplier_order_id: so.id,
            store_id: "store_a",
          })
          expect(r.swept).toBe(true)
          expect(r.events.map((e) => e.type)).toEqual([
            "ac.supplier_order.uncertain",
          ])
          expect(await status(so.id)).toBe("submission_uncertain")
          expect(await status(other.id)).toBe("submission_pending")
          expect(
            (
              await service.sweepSupplierOrder({
                supplier_order_id: so.id,
                store_id: "store_a",
              })
            ).swept
          ).toBe(false)
        })

        it("unknown → manual intervention with an exception", async () => {
          const so = await uncertain()
          const r = await service.recordReconciliation({
            supplier_order_id: so.id,
            store_id: "store_a",
            actor: ADMIN,
            result: { kind: "unknown", code: "capability_unsupported" },
          })
          expect(r.order.status).toBe("manual_intervention")
          expect(r.exceptions).toEqual([
            expect.objectContaining({ kind: "supplier_submission_uncertain" }),
          ])
        })

        it("a supplier-side rejection or cancellation found by lookup", async () => {
          const so = await uncertain()
          const snap = {
            external_order_ref: "X1",
            idempotency_key: null,
            confirmed_cost_minor: null,
            currency: "eur",
          }
          const r = await service.recordReconciliation({
            supplier_order_id: so.id,
            store_id: "store_a",
            actor: ADMIN,
            result: {
              kind: "found",
              snapshot: { ...snap, status: "rejected" },
            },
          })
          expect(r.order.status).toBe("rejected")
          const so2 = (await create({ order_id: "order_2" })).supplier_orders[0]
          await attempt(
            so2.id,
            new SimulationSupplierOrderConnector({
              defaultScenario: "timeout_after_accept",
            })
          )
          const r2 = await service.recordReconciliation({
            supplier_order_id: so2.id,
            store_id: "store_a",
            actor: ADMIN,
            result: {
              kind: "found",
              snapshot: { ...snap, status: "cancelled" },
            },
          })
          expect(r2.order.status).toBe("manual_intervention")
        })

        it("only an uncertain order, only in its store", async () => {
          const so = await one()
          expect(
            await failure(
              service.recordReconciliation({
                supplier_order_id: so.id,
                store_id: "store_a",
                actor: ADMIN,
                result: { kind: "absent" },
              })
            )
          ).toMatchObject({ code: "invalid_state" })
          expect(
            await failure(
              service.recordReconciliation({
                supplier_order_id: so.id,
                store_id: "store_b",
                actor: ADMIN,
                result: { kind: "absent" },
              })
            )
          ).toMatchObject({ status: 404 })
        })
      })

      describe("shipments", () => {
        const accepted = async () => {
          const so = await one()
          await attempt(so.id, new SimulationSupplierOrderConnector())
          return service.getSupplierOrder(so.id, "store_a")
        }
        const ship = (
          so: { id: string },
          items: any[],
          over: Record<string, unknown> = {}
        ) =>
          service.recordShipment({
            supplier_order_id: so.id,
            store_id: "store_a",
            source: "supplier",
            observed_at: "2026-12-11T10:00:00Z",
            items,
            ...over,
          })

        it("partial then complete: processing → partially_shipped → shipped → delivered", async () => {
          const so = await accepted()
          const [a, b] = so.items
          const p1 = await ship(
            so,
            [{ supplier_order_item_id: a.id, quantity: 1 }],
            {
              external_shipment_ref: "P1",
              carrier_code: "postnl",
              tracking_number: "3SABC1234",
              tracking_url: "https://jouw.postnl.nl/track/3SABC1234",
            }
          )
          expect(p1.order.status).toBe("partially_shipped")
          expect(p1.shipment).toMatchObject({
            tracking_url: "https://jouw.postnl.nl/track/3SABC1234",
            tracking_url_rejected: null,
            connector_kind: "simulation",
          })
          const again = await ship(
            so,
            [{ supplier_order_item_id: a.id, quantity: 1 }],
            { external_shipment_ref: "P1" }
          )
          expect(again.created).toBe(false)
          expect(
            await failure(
              ship(so, [{ supplier_order_item_id: a.id, quantity: 2 }])
            )
          ).toMatchObject({ code: "quantity_exceeded" })
          const p2 = await ship(
            so,
            [
              { supplier_order_item_id: a.id, quantity: 1 },
              { supplier_order_item_id: b.id, quantity: 1 },
            ],
            {
              external_shipment_ref: "P2",
              carrier_code: "dhl",
              tracking_url: "https://evil.example/track",
            }
          )
          expect(p2.order.status).toBe("shipped")
          expect(p2.shipment).toMatchObject({
            tracking_url: null,
            tracking_url_rejected: "host_not_allowed",
          })
          const d1 = await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: p1.shipment.id,
            status: "in_transit",
            source: "carrier",
            observed_at: "2026-12-11T11:00:00Z",
          })
          expect(d1).toMatchObject({ applied: true, duplicate: false })
          const dup = await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: p1.shipment.id,
            status: "in_transit",
            source: "carrier",
            observed_at: "2026-12-11T11:00:00Z",
          })
          expect(dup).toMatchObject({ applied: false, duplicate: true })
          await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: p1.shipment.id,
            status: "out_for_delivery",
            source: "carrier",
            observed_at: "2026-12-11T12:00:00Z",
          })
          const del1 = await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: p1.shipment.id,
            status: "delivered",
            source: "carrier",
            observed_at: "2026-12-11T13:00:00Z",
          })
          expect(del1.events.map((e) => e.type)).toEqual([
            "ac.shipment.updated",
            "ac.shipment.delivered",
          ])
          expect(await status(so.id)).toBe("shipped")
          // Late, out-of-order supplier update: kept as evidence, status unchanged.
          const late = await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: p1.shipment.id,
            status: "in_transit",
            source: "supplier",
            observed_at: "2026-12-11T09:00:00Z",
          })
          expect(late).toMatchObject({
            applied: false,
            duplicate: false,
            shipment: { status: "delivered" },
          })
          expect(
            await failure(
              service.recordShipmentStatus({
                store_id: "store_a",
                shipment_id: p1.shipment.id,
                status: "pending",
                source: "admin",
                actor: ADMIN,
                observed_at: "2026-12-11T14:00:00Z",
              })
            )
          ).toMatchObject({ code: "invalid_transition" })
          // By external reference, with an estimate.
          await service.recordShipmentStatus({
            store_id: "store_a",
            supplier_order_id: so.id,
            external_shipment_ref: "P2",
            status: "in_transit",
            source: "supplier",
            observed_at: "2026-12-11T11:00:00Z",
            estimated_delivery: "2026-12-13T00:00:00Z",
          })
          await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: p2.shipment.id,
            status: "out_for_delivery",
            source: "carrier",
            observed_at: "2026-12-12T08:00:00Z",
          })
          await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: p2.shipment.id,
            status: "delivered",
            source: "carrier",
            observed_at: "2026-12-12T13:00:00Z",
          })
          expect(await status(so.id)).toBe("delivered")
          const trace = (await service.getTrace("order_1", "store_a"))
            .supplier_orders[0]
          expect(trace.shipments).toHaveLength(2)
          expect(
            trace.shipments[0].status_events.map((e) => [e.status, e.applied])
          ).toEqual([
            ["in_transit", false],
            ["pending", true],
            ["in_transit", true],
            ["out_for_delivery", true],
            ["delivered", true],
          ])
          expect(trace.shipments[1]).toMatchObject({
            estimated_delivery: new Date("2026-12-13T00:00:00Z"),
            estimated_delivery_source: "supplier",
          })
          expect(trace.shipments[1].items).toHaveLength(2)
          expect(trace.transitions.map((t) => t.to)).toEqual([
            "draft",
            "submission_pending",
            "accepted",
            "processing",
            "partially_shipped",
            "shipped",
            "delivered",
          ])
        })

        it("a lost parcel sends the order to manual intervention with an exception", async () => {
          const so = await accepted()
          const s = await ship(
            so,
            so.items.map((i) => ({
              supplier_order_item_id: i.id,
              quantity: i.quantity,
            }))
          )
          expect(s.order.status).toBe("shipped")
          const lost = await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: s.shipment.id,
            status: "lost",
            source: "carrier",
            observed_at: "2026-12-12T00:00:00Z",
          })
          expect(lost.exceptions).toEqual([
            expect.objectContaining({
              kind: "shipment_delayed",
              reason_code: "shipment_lost",
            }),
          ])
          expect(await status(so.id)).toBe("manual_intervention")
        })

        it("a parcel for a supplier order being cancelled raises cancellation_conflict (B133-06)", async () => {
          const fresh = async (order_id: string) => {
            const so = (await create({ order_id })).supplier_orders[0]
            await attempt(so.id, new SimulationSupplierOrderConnector())
            return service.getSupplierOrder(so.id, "store_a")
          }
          for (const status of ["cancellation_requested", "cancelled"]) {
            const so = await fresh(`order_${status}`)
            await sql(
              `update "supplier_order" set "status" = ? where "id" = ?`,
              [status, so.id]
            )
            const s = await ship(so, [
              { supplier_order_item_id: so.items[0].id, quantity: 1 },
            ])
            expect(s.created).toBe(true)
            expect(s.order.status).toBe(status)
            expect(s.exceptions).toEqual([
              expect.objectContaining({
                kind: "cancellation_conflict",
                reason_code: "shipment_after_cancel",
                supplier_order_id: so.id,
              }),
            ])
          }
          // An ordinary parcel raises nothing.
          const ok = await fresh("order_plain")
          const s = await ship(ok, [
            { supplier_order_item_id: ok.items[0].id, quantity: 1 },
          ])
          expect(s.exceptions).toEqual([])
        })

        it("a replayed parcel for a cancelled supplier order re-raises the exception (IR-W2-131 M1)", async () => {
          // The exception opens after commit: a crash or failed port before
          // that must not lose it, so the supplier's retry raises it again.
          const so = (await create({ order_id: "order_replay" }))
            .supplier_orders[0]
          await attempt(so.id, new SimulationSupplierOrderConnector())
          await sql(
            `update "supplier_order" set "status" = 'cancelled' where "id" = ?`,
            [so.id]
          )
          const cur = await service.getSupplierOrder(so.id, "store_a")
          const items = [
            { supplier_order_item_id: cur.items[0].id, quantity: 1 },
          ]
          const first = await ship(cur, items, {
            external_shipment_ref: "REPLAY-1",
          })
          expect(first.created).toBe(true)
          const again = await ship(cur, items, {
            external_shipment_ref: "REPLAY-1",
          })
          expect(again.created).toBe(false)
          expect(again.shipment.id).toBe(first.shipment.id)
          expect(again.exceptions).toEqual([
            expect.objectContaining({
              kind: "cancellation_conflict",
              reason_code: "shipment_after_cancel",
              supplier_order_id: so.id,
            }),
          ])
          // A replay for an ordinary supplier order stays silent.
          const ok = (await create({ order_id: "order_replay_ok" }))
            .supplier_orders[0]
          await attempt(ok.id, new SimulationSupplierOrderConnector())
          const okCur = await service.getSupplierOrder(ok.id, "store_a")
          const okItems = [
            { supplier_order_item_id: okCur.items[0].id, quantity: 1 },
          ]
          await ship(okCur, okItems, { external_shipment_ref: "REPLAY-2" })
          const okAgain = await ship(okCur, okItems, {
            external_shipment_ref: "REPLAY-2",
          })
          expect(okAgain.created).toBe(false)
          expect(okAgain.exceptions).toEqual([])
        })

        it("records a shipment that arrives already delivered or lost", async () => {
          const so = await accepted()
          const s = await ship(
            so,
            so.items.map((i) => ({
              supplier_order_item_id: i.id,
              quantity: i.quantity,
            })),
            { status: "delivered" }
          )
          expect(s.order.status).toBe("delivered")
          expect(s.events.map((e) => e.type)).toEqual([
            "ac.shipment.updated",
            "ac.shipment.delivered",
          ])
          const so2 = (await create({ order_id: "order_2" })).supplier_orders[0]
          await attempt(so2.id, new SimulationSupplierOrderConnector())
          const full2 = await service.getSupplierOrder(so2.id, "store_a")
          const l = await ship(
            full2,
            [{ supplier_order_item_id: full2.items[0].id, quantity: 1 }],
            { status: "returned_to_sender" }
          )
          expect(l.order.status).toBe("manual_intervention")
          expect(l.exceptions[0]).toMatchObject({
            reason_code: "shipment_returned_to_sender",
          })
          // Later shipment facts are stored as evidence; leaving manual
          // intervention stays an admin decision.
          const rest = await ship(
            full2,
            [
              { supplier_order_item_id: full2.items[0].id, quantity: 1 },
              { supplier_order_item_id: full2.items[1].id, quantity: 1 },
            ],
            { external_shipment_ref: "SHIP-2", status: "in_transit" }
          )
          expect(rest.order.status).toBe("manual_intervention")
          const done = await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: rest.shipment.id,
            status: "out_for_delivery",
            source: "carrier",
            observed_at: "2026-12-12T00:00:00Z",
          })
          expect(done.applied).toBe(true)
          await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: rest.shipment.id,
            status: "delivered",
            source: "carrier",
            observed_at: "2026-12-13T00:00:00Z",
          })
          expect(await status(so2.id)).toBe("manual_intervention")
        })

        it("validates input and store scope", async () => {
          const so = await accepted()
          const item = { supplier_order_item_id: so.items[0].id, quantity: 1 }
          expect(await failure(ship(so, []))).toMatchObject({ status: 400 })
          expect(await failure(ship(so, [item, item]))).toMatchObject({
            status: 400,
          })
          expect(
            await failure(
              ship(so, [{ supplier_order_item_id: "nope", quantity: 1 }])
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(ship(so, [{ ...item, quantity: 0 }]))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(ship(so, [item], { tracking_number: "x" }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(ship(so, [item], { carrier_code: "Bad Code" }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(ship(so, [item], { source: "customer" }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(ship(so, [item], { observed_at: "soon" }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(ship(so, [item], { status: "teleported" }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(ship(so, [item], { external_shipment_ref: "<x>" }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(ship(so, [item], { raw_code: "NOT OK" }))
          ).toMatchObject({ status: 400 })
          expect(
            await failure(ship(so, [item], { store_id: "store_b" }))
          ).toMatchObject({ status: 404 })
          const draft = (await create({ order_id: "order_3" }))
            .supplier_orders[0]
          expect(await failure(ship(draft, [item]))).toMatchObject({
            code: "invalid_state",
          })
          const s = await ship(so, [item])
          expect(
            await failure(
              service.recordShipmentStatus({
                store_id: "store_b",
                shipment_id: s.shipment.id,
                status: "in_transit",
                source: "carrier",
                observed_at: "2026-12-11T00:00:00Z",
              })
            )
          ).toMatchObject({ status: 404 })
          expect(
            await failure(
              service.recordShipmentStatus({
                store_id: "store_a",
                shipment_id: s.shipment.id,
                status: "flying" as never,
                source: "carrier",
                observed_at: "2026-12-11T00:00:00Z",
              })
            )
          ).toMatchObject({ status: 400 })
        })
      })

      describe("reads and store isolation", () => {
        it("store B cannot read or change store A's supplier order", async () => {
          const so = await one()
          expect(
            await failure(service.getSupplierOrder(so.id, "store_b"))
          ).toMatchObject({ status: 404 })
          expect(
            await failure(service.getTrace("order_1", "store_b"))
          ).toMatchObject({ status: 404 })
          expect(
            (await service.listScoped({ store_id: "store_b" })).count
          ).toBe(0)
          expect(await failure(claim(so.id, "store_b"))).toMatchObject({
            status: 404,
          })
          expect(
            await failure(
              service.resetBlocked({
                supplier_order_id: so.id,
                store_id: "store_b",
                actor: ADMIN,
              })
            )
          ).toMatchObject({ status: 404 })
          const c = await claim(so.id)
          expect(
            await failure(
              service.markSent({
                submission_id: c.submission.id,
                store_id: "store_b",
                authorization: ALLOW,
                send_lease_ms: 1000,
              })
            )
          ).toMatchObject({ status: 404 })
          expect(await status(so.id)).toBe("submission_pending")
        })

        it("lists with filters and paging", async () => {
          await create()
          await create({
            order_id: "order_2",
            routing: routed([["sup_2", [["line_c", 1, 100]]]]),
          })
          expect(
            (await service.listScoped({ store_id: "store_a" })).count
          ).toBe(2)
          expect(
            (
              await service.listScoped({
                store_id: "store_a",
                supplier_id: "sup_2",
              })
            ).supplier_orders[0].order_id
          ).toBe("order_2")
          expect(
            (
              await service.listScoped({
                store_id: "store_a",
                order_id: "order_1",
                status: "draft",
              })
            ).count
          ).toBe(1)
          expect(
            (
              await service.listScoped(
                { store_id: "store_a" },
                { limit: 1, offset: 1 }
              )
            ).supplier_orders
          ).toHaveLength(1)
          expect(
            await failure(
              service.listScoped({
                store_id: "store_a",
                status: "nope" as never,
              })
            )
          ).toMatchObject({ status: 400 })
          expect(
            await failure(service.getSupplierOrder("missing", "store_a"))
          ).toMatchObject({ status: 404 })
        })

        it("guards the attempt lifecycle against out-of-order calls", async () => {
          const so = await one()
          const c = await claim(so.id)
          // A refusal without policy version or reasons is stored with safe defaults.
          await service.recordGovernanceRefusal({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: { decision: "deny" } as never,
          })
          const [auth] = await sql(
            `select "policy_version", "reasons" from "supplier_order_authorization" where "submission_id" = ?`,
            [c.submission.id]
          )
          expect(auth).toEqual({ policy_version: "unknown", reasons: [] })
          expect(
            await failure(
              service.recordGovernanceRefusal({
                submission_id: c.submission.id,
                store_id: "store_a",
                authorization: DENY,
              })
            )
          ).toMatchObject({ code: "invalid_state", status: 409 })
          expect(
            await failure(
              service.markSent({
                submission_id: c.submission.id,
                store_id: "store_a",
                authorization: ALLOW,
                send_lease_ms: 60_000,
              })
            )
          ).toMatchObject({ status: 409 })
        })

        it("refuses an invalid supplier reference in an ack or a snapshot", async () => {
          const so = await one()
          const c = await claim(so.id)
          await service.markSent({
            submission_id: c.submission.id,
            store_id: "store_a",
            authorization: ALLOW,
            send_lease_ms: 60_000,
          })
          expect(
            await failure(
              service.recordSubmissionOutcome({
                submission_id: c.submission.id,
                store_id: "store_a",
                outcome: {
                  kind: "accepted",
                  ack: {
                    external_order_ref: "bad ref with spaces",
                    status: "accepted",
                    confirmed_cost_minor: 1,
                    currency: "eur",
                    accepted_at: "2026-12-11T00:00:00Z",
                  },
                },
              })
            )
          ).toMatchObject({ code: "invalid_request", status: 400 })
          await service.recordSubmissionOutcome({
            submission_id: c.submission.id,
            store_id: "store_a",
            outcome: { kind: "uncertain", code: "timeout" },
          })
          const found = (external_order_ref: string, cost: number | null) =>
            service.recordReconciliation({
              supplier_order_id: so.id,
              store_id: "store_a",
              actor: ADMIN,
              result: {
                kind: "found",
                snapshot: {
                  external_order_ref,
                  idempotency_key: null,
                  status: "accepted",
                  confirmed_cost_minor: cost,
                  currency: "eur",
                },
              },
            })
          expect(await failure(found("bad ref", 1))).toMatchObject({
            code: "invalid_request",
          })
          const r = await found("SIM-NULL-COST", null)
          expect(r.order).toMatchObject({
            status: "accepted",
            confirmed_cost_minor: null,
          })
          expect(r.governance).toMatchObject({
            status: "succeeded",
            amount_minor: null,
          })
        })

        it("validates shipment estimates, raw codes and admin sources", async () => {
          const so = await one()
          await attempt(so.id, new SimulationSupplierOrderConnector())
          const full = await service.getSupplierOrder(so.id, "store_a")
          const base = {
            supplier_order_id: so.id,
            store_id: "store_a",
            observed_at: "2026-12-11T10:00:00Z",
            items: [{ supplier_order_item_id: full.items[0].id, quantity: 1 }],
          }
          expect(
            await failure(
              service.recordShipment({
                ...base,
                source: "supplier",
                estimated_delivery: "2026-12-15T00:00:00Z",
                estimated_delivery_source: "Bad Source!",
              })
            )
          ).toMatchObject({ code: "invalid_request", status: 400 })
          const s = await service.recordShipment({
            ...base,
            source: "admin",
            actor: ADMIN,
            external_shipment_ref: "admin:k1",
            estimated_delivery: "2026-12-15T00:00:00Z",
          })
          expect(s.shipment).toMatchObject({
            source: "admin",
            estimated_delivery_source: "admin",
          })
          expect(s.order.status).toBe("partially_shipped")
          expect(
            await failure(
              service.recordShipmentStatus({
                store_id: "store_a",
                shipment_id: s.shipment.id,
                status: "in_transit",
                source: "admin",
                actor: ADMIN,
                observed_at: "2026-12-12T00:00:00Z",
                raw_code: "NOT VALID",
              })
            )
          ).toMatchObject({ code: "invalid_request" })
          const byRef = await service.recordShipmentStatus({
            store_id: "store_a",
            supplier_order_id: so.id,
            external_shipment_ref: "admin:k1",
            status: "in_transit",
            source: "admin",
            actor: ADMIN,
            observed_at: "2026-12-12T00:00:00Z",
          })
          expect(byRef.applied).toBe(true)
          expect(
            await failure(
              service.recordShipmentStatus({
                store_id: "store_a",
                supplier_order_id: so.id,
                status: "in_transit",
                source: "admin",
                actor: ADMIN,
                observed_at: "2026-12-12T00:00:00Z",
              } as never)
            )
          ).toMatchObject({ status: 404 })
        })

        it("records the admin user on admin shipment facts and refuses them without one", async () => {
          const so = await one()
          await attempt(so.id, new SimulationSupplierOrderConnector())
          const full = await service.getSupplierOrder(so.id, "store_a")
          const entry = {
            supplier_order_id: so.id,
            store_id: "store_a",
            source: "admin" as const,
            external_shipment_ref: "admin:audit-1",
            carrier_code: "postnl",
            tracking_number: "3SABC12345",
            observed_at: "2026-12-11T10:00:00Z",
            items: full.items.map((i) => ({
              supplier_order_item_id: i.id,
              quantity: i.quantity,
            })),
          }
          for (const actor of [undefined, WORKER])
            expect(
              await failure(service.recordShipment({ ...entry, actor }))
            ).toMatchObject({ code: "forbidden", status: 403 })
          const s = await service.recordShipment({ ...entry, actor: ADMIN })
          expect(s.shipment).toMatchObject({
            actor_type: "admin",
            actor_id: ADMIN.id,
          })
          expect(s.order.status).toBe("shipped")
          const st = await service.recordShipmentStatus({
            store_id: "store_a",
            shipment_id: s.shipment.id,
            status: "in_transit",
            source: "admin",
            observed_at: "2026-12-12T00:00:00Z",
            actor: ADMIN,
          })
          expect(st.applied).toBe(true)
          expect(
            await failure(
              service.recordShipmentStatus({
                store_id: "store_a",
                shipment_id: s.shipment.id,
                status: "out_for_delivery",
                source: "admin",
                observed_at: "2026-12-12T01:00:00Z",
              })
            )
          ).toMatchObject({ status: 403 })
          const events = await sql(
            `select "status", "actor_type", "actor_id" from "shipment_status_event" where "shipment_id" = ? order by "observed_at"`,
            [s.shipment.id]
          )
          expect(events).toEqual([
            { status: "pending", actor_type: "admin", actor_id: ADMIN.id },
            { status: "in_transit", actor_type: "admin", actor_id: ADMIN.id },
          ])
          const [t] = await sql(
            `select "actor_type", "actor_id" from "supplier_order_transition" where "supplier_order_id" = ? and "to_status" = 'shipped'`,
            [so.id]
          )
          expect(t).toEqual({ actor_type: "admin", actor_id: ADMIN.id })
          // Supplier data stays recorded as the system.
          const so2 = (await create({ order_id: "order_2" })).supplier_orders[0]
          await attempt(so2.id, new SimulationSupplierOrderConnector())
          const full2 = await service.getSupplierOrder(so2.id, "store_a")
          const sup = await service.recordShipment({
            supplier_order_id: so2.id,
            store_id: "store_a",
            source: "supplier",
            external_shipment_ref: "SUP-1",
            observed_at: "2026-12-11T10:00:00Z",
            items: [{ supplier_order_item_id: full2.items[0].id, quantity: 1 }],
            actor: ADMIN,
          })
          expect(sup.shipment).toMatchObject({
            actor_type: "system",
            actor_id: "supplier_order",
          })
        })

        it("an admin key reused with another parcel is a conflict; the same parcel is a repeat", async () => {
          const so = await one()
          await attempt(so.id, new SimulationSupplierOrderConnector())
          const full = await service.getSupplierOrder(so.id, "store_a")
          const entry = {
            supplier_order_id: so.id,
            store_id: "store_a",
            source: "admin" as const,
            external_shipment_ref: "admin:k-reuse",
            tracking_number: "3SABC12345",
            observed_at: "2026-12-11T10:00:00Z",
            items: [{ supplier_order_item_id: full.items[0].id, quantity: 1 }],
            actor: ADMIN,
          }
          const first = await service.recordShipment(entry)
          expect(first.created).toBe(true)
          const again = await service.recordShipment({
            ...entry,
            observed_at: "2026-12-11T11:00:00Z",
          })
          expect([again.created, again.shipment.id]).toEqual([
            false,
            first.shipment.id,
          ])
          for (const changed of [
            { tracking_number: "3SXYZ99999" },
            {
              items: [
                { supplier_order_item_id: full.items[0].id, quantity: 2 },
              ],
            },
            { status: "in_transit" as const },
          ])
            expect(
              await failure(service.recordShipment({ ...entry, ...changed }))
            ).toMatchObject({ code: "idempotency_key_reused", status: 409 })
        })

        it("stores a pending exception when none could be opened", async () => {
          const so = await one()
          await service.recordPendingException({
            supplier_order_id: so.id,
            store_id: "store_a",
            reason: "no_exception_port",
            exception: {
              kind: "governance_denied",
              reason_code: "governance_denied",
              supplier_order_id: so.id,
              order_id: "order_1",
              store_id: "store_a",
            },
          })
          expect(
            (await service.getSupplierOrder(so.id, "store_a")).pending_exception
          ).toEqual({
            kind: "governance_denied",
            reason_code: "governance_denied",
            failure: "no_exception_port",
          })
        })
      })

      describe("pending exceptions for the sweep job", () => {
        const pend = (
          so: { id: string; order_id: string },
          reason_code: string
        ) =>
          service.recordPendingException({
            supplier_order_id: so.id,
            store_id: "store_a",
            reason: "exception_port_failed",
            exception: {
              kind: "supplier_rejected",
              reason_code,
              supplier_order_id: so.id,
              order_id: so.order_id,
              store_id: "store_a",
            },
          })

        it("lists pending exceptions oldest first, bounded", async () => {
          const a = await one()
          const b = (await create({ order_id: "order_2" })).supplier_orders[0]
          await create({ order_id: "order_3" })
          await pend(b, "first")
          await pend(a, "second")
          const all = await service.listPendingExceptions()
          expect(all).toEqual([
            {
              supplier_order_id: b.id,
              store_id: "store_a",
              order_id: "order_2",
              exception: {
                kind: "supplier_rejected",
                reason_code: "first",
                supplier_order_id: b.id,
                order_id: "order_2",
                store_id: "store_a",
              },
            },
            expect.objectContaining({ supplier_order_id: a.id }),
          ])
          expect(
            await service.listPendingExceptions({ limit: 1 })
          ).toHaveLength(1)
          expect(
            await service.listPendingExceptions({ limit: 0 })
          ).toHaveLength(1)
          expect(
            await service.listPendingExceptions({ limit: 10_000 })
          ).toHaveLength(2)
          expect(
            await service.listPendingExceptions({ limit: Number.NaN })
          ).toHaveLength(2)
        })

        it("clears only a matching record in its store (compare-and-clear)", async () => {
          const so = await one()
          await pend(so, "supplier_rejected")
          const clear = (o: Record<string, unknown> = {}) =>
            service.clearPendingException({
              supplier_order_id: so.id,
              store_id: "store_a",
              kind: "supplier_rejected",
              reason_code: "supplier_rejected",
              ...o,
            } as never)
          expect(await clear({ reason_code: "other" })).toEqual({
            cleared: false,
          })
          expect(await clear({ kind: "governance_denied" })).toEqual({
            cleared: false,
          })
          expect(await clear({ store_id: "store_b" })).toEqual({
            cleared: false,
          })
          expect(
            (await service.getSupplierOrder(so.id, "store_a")).pending_exception
          ).toMatchObject({
            kind: "supplier_rejected",
            reason_code: "supplier_rejected",
          })
          expect(await failure(clear({ kind: undefined }))).toMatchObject({
            status: 400,
          })
          expect(await clear()).toEqual({ cleared: true })
          expect(
            (await service.getSupplierOrder(so.id, "store_a")).pending_exception
          ).toBeNull()
          expect(await clear()).toEqual({ cleared: false })
          expect(await service.listPendingExceptions()).toEqual([])
        })
      })

      describe("migration", () => {
        it("creates the partial unique index that allows one live attempt", () => {
          const m = new Migration20261211165614({} as never, {} as never)
          const statements: string[] = []
          ;(m as any).addSql = (s: string) => statements.push(s)
          m.up()
          const all = statements.join("\n")
          expect(all).toContain(
            `ON "supplier_order_submission" ("supplier_order_id") WHERE state IN ('claimed', 'sent') AND deleted_at IS NULL`
          )
          expect(all).toContain(`"IDX_supplier_order_idempotency_key_unique"`)
          for (const t of [
            "supplier_order",
            "supplier_order_item",
            "supplier_order_transition",
            "supplier_order_submission",
            "supplier_order_authorization",
            "shipment",
            "shipment_item",
            "shipment_status_event",
          ])
            expect(all).toContain(`create table if not exists "${t}"`)
        })
      })
    })
  },
})
