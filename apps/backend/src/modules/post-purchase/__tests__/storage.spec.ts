import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import type { Authorization } from "../../../lib/ops/governance-port"
import { assessOrderRisk } from "../../../lib/order-ops/risk"
import {
  DEFAULT_RETURN_POLICY,
  evaluateReturn,
} from "../../../lib/post-purchase/returns"
import { Migration20261211182954 } from "../migrations/Migration20261211182954"
import PostPurchaseTransition from "../models/post-purchase-transition"
import RefundRequest from "../models/refund-request"
import ReturnRequest from "../models/return-request"
import RiskAssessment from "../models/risk-assessment"
import type PostPurchaseModuleService from "../service"
import type { Actor, PaymentFacts } from "../service"

jest.setTimeout(120000)

const ADMIN: Actor = { type: "admin", id: "user_admin1" }
const SYSTEM: Actor = { type: "system", id: "job_test" }
const ALLOW: Authorization = {
  decision: "allow",
  policy_version: "test-v1",
  approval_id: "apr_1",
}
const DENY: Authorization = {
  decision: "deny",
  policy_version: "test-v1",
  reasons: ["paused"],
}
const APPROVAL: Authorization = {
  decision: "require_approval",
  policy_version: "test-v1",
  reasons: ["level_3"],
  approval_request_id: "apr_req_1",
}
const STORE = "sc_a"

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

const payment = (over: Partial<PaymentFacts> = {}): PaymentFacts => ({
  payment_id: "pay_1",
  provider_id: "pp_stripe-checkout_stripe-checkout",
  provider_payment_ref: "pi_123",
  currency: "eur",
  captured_minor: 5_000,
  provider_refunded_minor: 0,
  ...over,
})

moduleIntegrationTestRunner<PostPurchaseModuleService>({
  moduleName: "post_purchase",
  resolve: "./src/modules/post-purchase",
  moduleModels: [
    RefundRequest,
    ReturnRequest,
    RiskAssessment,
    PostPurchaseTransition,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)
    let n = 0
    const order = () => `order_${++n}`
    const create = (order_id: string, over: Record<string, unknown> = {}) =>
      service.createRefundRequest({
        store_id: STORE,
        order_id,
        payment: payment(),
        amount_minor: 1_000,
        currency: "eur",
        reason_code: "damaged",
        idempotency_key: `key-${order_id}-${Math.random().toString(36).slice(2)}`,
        actor: ADMIN,
        ...over,
      } as never)

    /** A refund moved to submitted for attempt 1. */
    async function submitted(order_id = order(), amount = 1_000) {
      const { refund } = await create(order_id, { amount_minor: amount })
      await service.submitRefundForApproval({
        refund_request_id: refund.id,
        store_id: STORE,
        actor: ADMIN,
      })
      return service.beginRefundSubmission({
        refund_request_id: refund.id,
        store_id: STORE,
        attempt: 1,
        governance_key: `refund:${refund.id}:attempt:1`,
        authorization: ALLOW,
        actor: ADMIN,
      })
    }

    it("generated writers are disabled", async () => {
      for (const m of [
        "RefundRequests",
        "ReturnRequests",
        "RiskAssessments",
        "PostPurchaseTransitions",
      ]) {
        for (const v of [
          "create",
          "update",
          "delete",
          "softDelete",
          "restore",
        ]) {
          expect((await failure((service as any)[`${v}${m}`]({}))).code).toBe(
            "write_forbidden"
          )
        }
      }
    })

    describe("refund requests", () => {
      it("creates a requested refund with a transition, idempotent on the key", async () => {
        const o = order()
        const first = await create(o, { idempotency_key: "same-key-0001" })
        expect(first.created).toBe(true)
        expect(first.refund).toMatchObject({
          status: "requested",
          amount_minor: 1_000,
          attempt: 0,
          idempotency_key: `${STORE}:same-key-0001`,
          provider_payment_ref: "pi_123",
        })
        const again = await create(o, { idempotency_key: "same-key-0001" })
        expect(again).toEqual({ refund: first.refund, created: false })
        expect(
          (
            await failure(
              create(o, { idempotency_key: "same-key-0001", amount_minor: 999 })
            )
          ).code
        ).toBe("idempotency_conflict")
        const full = await service.getRefund(first.refund.id, STORE)
        expect(
          full.transitions.map((t) => [t.from_status, t.to_status])
        ).toEqual([[null, "requested"]])
      })

      it("refuses more than captured minus refunded minus committed", async () => {
        const o = order()
        await create(o, { amount_minor: 3_000 })
        const e = await failure(create(o, { amount_minor: 2_001 }))
        expect(e).toMatchObject({
          code: "refund_exceeds_captured",
          status: 409,
        })
        await create(o, {
          amount_minor: 1_000,
          payment: payment({ provider_refunded_minor: 1_000 }),
        })
        expect(
          (
            await failure(
              create(o, {
                amount_minor: 1,
                payment: payment({ provider_refunded_minor: 1_000 }),
              })
            )
          ).code
        ).toBe("refund_exceeds_captured")
      })

      it("refuses a currency other than the payment's and invalid input", async () => {
        expect((await failure(create(order(), { currency: "usd" }))).code).toBe(
          "currency_mismatch"
        )
        expect((await failure(create(order(), { amount_minor: 0 }))).code).toBe(
          "invalid_request"
        )
        expect(
          (await failure(create(order(), { idempotency_key: "short" }))).code
        ).toBe("invalid_request")
        expect((await failure(create(order(), { extra: 1 }))).code).toBe(
          "invalid_request"
        )
      })

      it("20 concurrent refund requests on one order never exceed captured", async () => {
        const o = order()
        const results = await Promise.allSettled(
          Array.from({ length: 20 }, (_, i) =>
            create(o, {
              amount_minor: 300,
              idempotency_key: `concurrent-${o}-${i}`,
            })
          )
        )
        const ok = results.filter((r) => r.status === "fulfilled")
        const refused = results.filter(
          (r) =>
            r.status === "rejected" &&
            (r.reason as { code?: string }).code === "refund_exceeds_captured"
        )
        expect(ok).toHaveLength(16)
        expect(refused).toHaveLength(4)
        const [{ total }] = await sql(
          `select sum("amount_minor")::int as total from "refund_request" where "order_id" = ?`,
          [o]
        )
        expect(total).toBe(4_800)
      })

      it("20 concurrent mixed amounts across two orders hold per order", async () => {
        const a = order()
        const b = order()
        await Promise.allSettled(
          Array.from({ length: 20 }, (_, i) =>
            create(i % 2 ? a : b, {
              amount_minor: 700 + i * 13,
              idempotency_key: `mixed-${a}-${i}`,
            })
          )
        )
        for (const o of [a, b]) {
          const [{ total }] = await sql(
            `select coalesce(sum("amount_minor"), 0)::int as total from "refund_request" where "order_id" = ?`,
            [o]
          )
          expect(total).toBeLessThanOrEqual(5_000)
          expect(total).toBeGreaterThan(5_000 - 1_000)
        }
      })

      it("store isolation: another store sees 404 and cannot change it", async () => {
        const { refund } = await create(order())
        expect((await failure(service.getRefund(refund.id, "sc_b"))).code).toBe(
          "refund_not_found"
        )
        expect(
          (
            await failure(
              service.cancelRefund({
                refund_request_id: refund.id,
                store_id: "sc_b",
                reason_code: "x",
                actor: ADMIN,
              })
            )
          ).code
        ).toBe("refund_not_found")
        expect(await service.listRefunds({ store_id: "sc_b" })).toEqual([])
        expect(
          (
            await service.listRefunds({
              store_id: STORE,
              order_id: refund.order_id,
            })
          ).map((r) => r.id)
        ).toEqual([refund.id])
      })

      it("governance refusals change nothing but keep the approval request", async () => {
        const { refund } = await create(order())
        await service.submitRefundForApproval({
          refund_request_id: refund.id,
          store_id: STORE,
          actor: ADMIN,
        })
        const r = await service.recordRefundGovernance({
          refund_request_id: refund.id,
          store_id: STORE,
          authorization: APPROVAL,
        })
        expect(r).toMatchObject({
          status: "awaiting_approval",
          approval_request_id: "apr_req_1",
        })
        const d = await service.recordRefundGovernance({
          refund_request_id: refund.id,
          store_id: STORE,
          authorization: DENY,
        })
        expect(d).toMatchObject({
          status: "awaiting_approval",
          approval_request_id: "apr_req_1",
        })
        expect(
          (
            await failure(
              service.recordRefundGovernance({
                refund_request_id: refund.id,
                store_id: STORE,
                authorization: ALLOW,
              })
            )
          ).code
        ).toBe("invalid_request")
      })

      it("submission needs allow, the next attempt number, and a provider reference", async () => {
        const { refund } = await create(order())
        const begin = (over: Record<string, unknown>) =>
          service.beginRefundSubmission({
            refund_request_id: refund.id,
            store_id: STORE,
            attempt: 1,
            governance_key: "g",
            authorization: ALLOW,
            actor: ADMIN,
            ...over,
          } as never)
        // still `requested`
        expect((await failure(begin({}))).code).toBe("submission_in_progress")
        await service.submitRefundForApproval({
          refund_request_id: refund.id,
          store_id: STORE,
          actor: ADMIN,
        })
        expect((await failure(begin({ authorization: DENY }))).code).toBe(
          "governance_denied"
        )
        expect((await failure(begin({ attempt: 2 }))).code).toBe(
          "submission_in_progress"
        )
        const sent = await begin({})
        expect(sent).toMatchObject({
          status: "submitted",
          attempt: 1,
          attempt_state: "sent",
          approval_id: "apr_1",
          policy_version: "test-v1",
        })
        expect(sent.sent_at).toBeInstanceOf(Date)
        expect((await failure(begin({}))).code).toBe("submission_in_progress")
        const noRef = await create(order(), {
          payment: payment({ provider_payment_ref: null }),
        })
        await service.submitRefundForApproval({
          refund_request_id: noRef.refund.id,
          store_id: STORE,
          actor: ADMIN,
        })
        expect(
          (await failure(begin({ refund_request_id: noRef.refund.id }))).code
        ).toBe("payment_ref_missing")
      })

      it("two concurrent submissions of one attempt: exactly one wins", async () => {
        const { refund } = await create(order())
        await service.submitRefundForApproval({
          refund_request_id: refund.id,
          store_id: STORE,
          actor: ADMIN,
        })
        const results = await Promise.allSettled(
          Array.from({ length: 10 }, () =>
            service.beginRefundSubmission({
              refund_request_id: refund.id,
              store_id: STORE,
              attempt: 1,
              governance_key: "g",
              authorization: ALLOW,
              actor: ADMIN,
            })
          )
        )
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        const full = await service.getRefund(refund.id, STORE)
        expect(full.transitions.map((t) => t.to_status)).toEqual([
          "requested",
          "awaiting_approval",
          "approved",
          "submitted",
        ])
      })

      it("B183-09: finds the refund of a webhook event across stores by our id, else by the Stripe refund id", async () => {
        const s = await submitted()
        expect(
          (
            await service.findRefundForProviderEvent({
              refund_request_id: s.id,
              provider_refund_id: "re_wh_1",
            })
          )?.id
        ).toBe(s.id)
        // No Stripe refund id recorded yet: a lookup by refund id finds nothing.
        expect(
          await service.findRefundForProviderEvent({
            refund_request_id: null,
            provider_refund_id: "re_wh_1",
          })
        ).toBeNull()
        await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: {
              kind: "refund",
              refund: {
                id: "re_wh_1",
                status: "pending",
                amount_minor: 1_000,
                currency: "eur",
              },
            },
          },
          actor: SYSTEM,
        })
        const byRefund = await service.findRefundForProviderEvent({
          refund_request_id: null,
          provider_refund_id: "re_wh_1",
        })
        expect(byRefund).toMatchObject({ id: s.id, store_id: STORE })
        expect(
          await service.findRefundForProviderEvent({
            refund_request_id: "pprfd_missing",
            provider_refund_id: "re_wh_1",
          })
        ).toBeNull()
        expect(
          (
            await failure(
              service.findRefundForProviderEvent({
                refund_request_id: "bad id; drop",
                provider_refund_id: "re_wh_1",
              })
            )
          ).code
        ).toBe("invalid_request")
      })

      it("succeeded only from the provider's succeeded refund of the exact amount", async () => {
        const s = await submitted()
        const pending = await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: {
              kind: "refund",
              refund: {
                id: "re_1",
                status: "pending",
                amount_minor: 1_000,
                currency: "eur",
              },
            },
          },
          actor: SYSTEM,
        })
        expect(pending.refund).toMatchObject({
          status: "submitted",
          attempt_state: "pending",
          provider_refund_id: "re_1",
        })
        const mismatch = await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: {
              kind: "refund",
              refund: {
                id: "re_1",
                status: "succeeded",
                amount_minor: 999,
                currency: "eur",
              },
            },
          },
          actor: SYSTEM,
        })
        expect(mismatch.refund).toMatchObject({
          status: "submitted",
          attempt_state: "mismatch",
        })
        const ok = await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "lookup",
            lookup: {
              kind: "found",
              refund: {
                id: "re_1",
                status: "succeeded",
                amount_minor: 1_000,
                currency: "eur",
              },
            },
            now: new Date(),
            settle_ms: 0,
          },
          actor: SYSTEM,
        })
        expect(ok.applied).toBe(true)
        expect(ok.refund).toMatchObject({
          status: "succeeded",
          attempt_state: "succeeded",
          provider_status: "succeeded",
        })
        expect(ok.refund.succeeded_at).toBeInstanceOf(Date)
        // A late answer changes nothing.
        const late = await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: { kind: "rejected", code: "x" },
          },
          actor: SYSTEM,
        })
        expect(late.applied).toBe(false)
        expect(late.refund.status).toBe("succeeded")
      })

      it("unknown stays submitted; a lookup inside the settle window is too early; absent after it fails", async () => {
        const s = await submitted()
        const unknown = await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: { kind: "unknown", code: "stripe_no_answer" },
          },
          actor: SYSTEM,
        })
        expect(unknown.refund).toMatchObject({
          status: "submitted",
          attempt_state: "uncertain",
          outcome_code: "stripe_no_answer",
        })
        const lookup = (now: Date, settle_ms: number) =>
          service.recordRefundOutcome({
            refund_request_id: s.id,
            store_id: STORE,
            attempt: 1,
            answer: {
              source: "lookup",
              lookup: { kind: "absent" },
              now,
              settle_ms,
            },
            actor: SYSTEM,
          })
        expect((await failure(lookup(new Date(), 60_000))).code).toBe(
          "reconcile_too_early"
        )
        const failed = await lookup(new Date(Date.now() + 120_000), 60_000)
        expect(failed.refund).toMatchObject({
          status: "failed",
          outcome_code: "not_found_at_provider",
        })
        // An answer for an older attempt is not applied.
        const stale = await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 0,
          answer: { source: "create", outcome: { kind: "unknown", code: "x" } },
          actor: SYSTEM,
        })
        expect(stale.applied).toBe(false)
      })

      it("a rejected submission fails; resubmission is admin-only, needs the confirm, re-checks the amount, attempt 2", async () => {
        const o = order()
        const s = await submitted(o, 3_000)
        await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: { kind: "rejected", code: "stripe_refused" },
          },
          actor: SYSTEM,
        })
        // SEC-0915-56: a failed request still holds its share (its Stripe
        // refund may exist): 3_000 + 2_500 > 5_000 is refused, 2_000 fits.
        expect((await failure(create(o, { amount_minor: 2_500 }))).code).toBe(
          "refund_exceeds_captured"
        )
        await create(o, { amount_minor: 2_000 })
        const resubmit = (
          actor: Actor,
          p: PaymentFacts | null = payment(),
          auth: Authorization = ALLOW
        ) =>
          service.beginRefundSubmission({
            refund_request_id: s.id,
            store_id: STORE,
            attempt: 2,
            governance_key: `refund:${s.id}:attempt:2`,
            authorization: auth,
            actor,
            retry_payment: p,
          })
        expect((await failure(resubmit(ADMIN))).code).toBe(
          "governance_unconfirmed"
        )
        expect(
          (
            await failure(
              service.markGovernanceConfirmed({
                refund_request_id: s.id,
                store_id: STORE,
                attempt: 2,
              })
            )
          ).code
        ).toBe("invalid_state")
        const confirmed = await service.markGovernanceConfirmed({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
        })
        expect(confirmed.governance_confirmed_at).toBeInstanceOf(Date)
        expect((await failure(resubmit(SYSTEM))).code).toBe("admin_required")
        expect((await failure(resubmit(ADMIN, null))).code).toBe(
          "invalid_state"
        )
        expect(
          (await failure(resubmit(ADMIN, payment({ payment_id: "pay_other" }))))
            .code
        ).toBe("invalid_state")
        // The retry excludes its own row: 5_000 - 2_000 fits 3_000, 4_000 does not.
        expect(
          (await failure(resubmit(ADMIN, payment({ captured_minor: 4_000 }))))
            .code
        ).toBe("refund_exceeds_captured")
        expect((await failure(resubmit(ADMIN, payment(), DENY))).code).toBe(
          "governance_denied"
        )
        // Still failed after every refusal: nothing is stuck in approved.
        expect((await service.getRefund(s.id, STORE)).status).toBe("failed")
        const again = await resubmit(ADMIN, payment({ captured_minor: 6_000 }))
        expect(again).toMatchObject({
          status: "submitted",
          attempt: 2,
          attempt_state: "sent",
          outcome_code: null,
          governance_confirmed_at: null,
        })
        expect(
          (await service.getRefund(s.id, STORE)).transitions
            .map((t) => t.to_status)
            .slice(-3)
        ).toEqual(["failed", "approved", "submitted"])
        // A live refund object for the old attempt is flagged as a late answer.
        const late = await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: {
              kind: "refund",
              refund: {
                id: "re_old",
                status: "succeeded",
                amount_minor: 3_000,
                currency: "eur",
              },
            },
          },
          actor: SYSTEM,
        })
        expect(late).toMatchObject({ applied: false, late_refund: true })
        const dead = await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: {
              kind: "refund",
              refund: {
                id: "re_old",
                status: "failed",
                amount_minor: 3_000,
                currency: "eur",
              },
            },
          },
          actor: SYSTEM,
        })
        expect(dead).toMatchObject({ applied: false, late_refund: false })
      })

      it("lookups use the database clock when no time is given", async () => {
        const s = await submitted()
        expect(
          (
            await failure(
              service.recordRefundOutcome({
                refund_request_id: s.id,
                store_id: STORE,
                attempt: 1,
                answer: {
                  source: "lookup",
                  lookup: { kind: "absent" },
                  settle_ms: 60_000,
                },
                actor: SYSTEM,
              })
            )
          ).code
        ).toBe("reconcile_too_early")
        const r = await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "lookup",
            lookup: { kind: "absent" },
            settle_ms: 0,
          },
          actor: SYSTEM,
        })
        expect(r.refund.status).toBe("failed")
      })

      it("cancel only from requested, awaiting_approval or failed", async () => {
        const { refund } = await create(order())
        const c = await service.cancelRefund({
          refund_request_id: refund.id,
          store_id: STORE,
          reason_code: "customer_withdrew",
          actor: ADMIN,
        })
        expect(c.status).toBe("cancelled")
        const s = await submitted()
        expect(
          (
            await failure(
              service.cancelRefund({
                refund_request_id: s.id,
                store_id: STORE,
                reason_code: "x",
                actor: ADMIN,
              })
            )
          ).code
        ).toBe("invalid_transition")
        expect(
          (
            await failure(
              service.cancelRefund({
                refund_request_id: s.id,
                store_id: STORE,
                reason_code: "Bad Code",
                actor: ADMIN,
              })
            )
          ).code
        ).toBe("invalid_request")
      })

      it("SEC-0915-56: a failed refund holds capacity and is cancelled only for the checked attempt", async () => {
        const o = order()
        const s = await submitted(o, 4_000)
        await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: { kind: "rejected", code: "stripe_refused" },
          },
          actor: SYSTEM,
        })
        expect((await service.getRefund(s.id, STORE)).status).toBe("failed")
        // PoC: the failed 4_000 no longer counted, so 5_000 could pay out again.
        expect((await failure(create(o, { amount_minor: 1_001 }))).code).toBe(
          "refund_exceeds_captured"
        )
        const cancel = (checked_attempt?: number) =>
          service.cancelRefund({
            refund_request_id: s.id,
            store_id: STORE,
            reason_code: "provider_checked",
            actor: ADMIN,
            ...(checked_attempt === undefined ? {} : { checked_attempt }),
          })
        expect((await failure(cancel())).code).toBe("provider_check_required")
        expect((await failure(cancel(0))).code).toBe("provider_check_required")
        expect((await failure(cancel(2))).code).toBe("provider_check_required")
        expect((await service.getRefund(s.id, STORE)).status).toBe("failed")
        expect((await cancel(1)).status).toBe("cancelled")
        // Cancelled releases the amount.
        expect((await create(o, { amount_minor: 5_000 })).created).toBe(true)
      })

      it("IR-W2-31 M2: failed -> succeeded only for the checked attempt and an exact succeeded refund", async () => {
        const s = await submitted(order(), 1_000)
        await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: { kind: "rejected", code: "stripe_refused" },
          },
          actor: SYSTEM,
        })
        const resolve = (over: Record<string, unknown> = {}) =>
          service.resolveFailedAsSucceeded({
            refund_request_id: s.id,
            store_id: STORE,
            checked_attempt: 1,
            found_attempt: 1,
            refund: {
              id: "re_found",
              status: "succeeded",
              amount_minor: 1_000,
              currency: "eur",
            },
            actor: ADMIN,
            ...over,
          } as never)
        expect((await failure(resolve({ checked_attempt: 2 }))).code).toBe(
          "invalid_state"
        )
        expect((await failure(resolve({ found_attempt: 2 }))).code).toBe(
          "invalid_state"
        )
        for (const refund of [
          {
            id: "re_x",
            status: "pending",
            amount_minor: 1_000,
            currency: "eur",
          },
          {
            id: "re_x",
            status: "succeeded",
            amount_minor: 999,
            currency: "eur",
          },
          {
            id: "re_x",
            status: "succeeded",
            amount_minor: 1_000,
            currency: "usd",
          },
        ])
          expect((await failure(resolve({ refund }))).code).toBe(
            "invalid_state"
          )
        const r = await resolve()
        expect(r).toMatchObject({
          status: "succeeded",
          attempt_state: "succeeded",
          provider_refund_id: "re_found",
          outcome_code: "provider_found_a1",
        })
        expect(r.succeeded_at).toBeInstanceOf(Date)
        expect((await failure(resolve())).code).toBe("invalid_state")
        expect(
          (await service.getRefund(s.id, STORE)).transitions.slice(-1)[0]
        ).toMatchObject({
          from_status: "failed",
          to_status: "succeeded",
          reason_code: "provider_refund_found",
          evidence_ref: "re_found",
        })
      })

      it("SEC-0915-57: every governance call claims a new number", async () => {
        const { refund } = await create(order())
        expect(refund.governance_seq).toBe(0)
        const claim = () =>
          service.claimGovernanceSeq({
            refund_request_id: refund.id,
            store_id: STORE,
          })
        expect(await claim()).toBe(1)
        expect(await claim()).toBe(2)
        const parallel = await Promise.all(
          Array.from({ length: 8 }, () => claim())
        )
        expect(new Set(parallel).size).toBe(8)
        expect(
          (
            await failure(
              service.claimGovernanceSeq({
                refund_request_id: refund.id,
                store_id: "sc_other",
              })
            )
          ).code
        ).toBe("refund_not_found")
        expect((await service.getRefund(refund.id, STORE)).governance_seq).toBe(
          10
        )
      })

      it("books a succeeded refund once", async () => {
        const s = await submitted()
        expect(
          (
            await failure(
              service.markRefundBooked({
                refund_request_id: s.id,
                store_id: STORE,
                ledger_entry_id: "fent_1",
              })
            )
          ).code
        ).toBe("invalid_state")
        await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: {
              kind: "refund",
              refund: {
                id: "re_2",
                status: "succeeded",
                amount_minor: 1_000,
                currency: "eur",
              },
            },
          },
          actor: SYSTEM,
        })
        const b = await service.markRefundBooked({
          refund_request_id: s.id,
          store_id: STORE,
          ledger_entry_id: "fent_1",
        })
        expect(b.ledger_entry_id).toBe("fent_1")
        await service.markRefundBooked({
          refund_request_id: s.id,
          store_id: STORE,
          ledger_entry_id: "fent_1",
        })
        expect(
          (
            await failure(
              service.markRefundBooked({
                refund_request_id: s.id,
                store_id: STORE,
                ledger_entry_id: "fent_2",
              })
            )
          ).code
        ).toBe("invalid_state")
      })

      it("hasPendingRefund is true until every refund is succeeded or cancelled", async () => {
        const o = order()
        expect(await service.hasPendingRefund(o)).toBe(false)
        const { refund } = await create(o)
        expect(await service.hasPendingRefund(o)).toBe(true)
        await service.cancelRefund({
          refund_request_id: refund.id,
          store_id: STORE,
          reason_code: "x",
          actor: ADMIN,
        })
        expect(await service.hasPendingRefund(o)).toBe(false)
        const s = await submitted(o)
        await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "create",
            outcome: { kind: "rejected", code: "x" },
          },
          actor: SYSTEM,
        })
        expect(await service.hasPendingRefund(o)).toBe(true) // failed can be retried
        expect((await failure(service.hasPendingRefund("bad id!"))).code).toBe(
          "invalid_request"
        )
      })

      it("B185-03 succeededRefundMinor sums only succeeded refunds of that currency", async () => {
        const o = order()
        expect(await service.succeededRefundMinor(o, "eur")).toBe(0)
        await create(o, { amount_minor: 300 }) // requested: not money back yet
        const s = await submitted(o, 1_000)
        expect(await service.succeededRefundMinor(o, "EUR")).toBe(0)
        await service.recordRefundOutcome({
          refund_request_id: s.id,
          store_id: STORE,
          attempt: 1,
          answer: {
            source: "lookup",
            lookup: {
              kind: "found",
              refund: {
                id: "re_b185",
                status: "succeeded",
                amount_minor: 1_000,
                currency: "eur",
              },
            },
            now: new Date(),
            settle_ms: 0,
          },
          actor: SYSTEM,
        })
        expect(await service.succeededRefundMinor(o, "EUR")).toBe(1_000)
        expect(await service.succeededRefundMinor(o, "usd")).toBe(0)
        expect(await service.succeededRefundMinor(order(), "eur")).toBe(0)
        expect(
          (await failure(service.succeededRefundMinor("bad id!", "eur"))).code
        ).toBe("invalid_request")
      })

      it("transition history is append-only in the database", async () => {
        const m = new Migration20261211182954({} as never, {} as never)
        await m.up()
        for (const q of (m.getQueries() as unknown as string[]).filter((q) =>
          /trigger|function|refund_request_amount_positive/i.test(q)
        ))
          await sql(q)
        const { refund } = await create(order())
        await expect(
          sql(
            `update "post_purchase_transition" set "reason_code" = 'x' where "subject_id" = ?`,
            [refund.id]
          )
        ).rejects.toThrow(/append_only/)
        await expect(
          sql(`delete from "post_purchase_transition" where "subject_id" = ?`, [
            refund.id,
          ])
        ).rejects.toThrow(/append_only/)
        await expect(
          sql(`truncate "post_purchase_transition"`)
        ).rejects.toThrow(/append_only/)
        await expect(
          sql(`update "refund_request" set "amount_minor" = 0 where "id" = ?`, [
            refund.id,
          ])
        ).rejects.toThrow(/refund_request_amount_positive/)
      })
    })

    describe("returns", () => {
      const NOW = new Date("2026-12-11T12:00:00Z")
      const ORDERED = [
        { order_line_id: "line_1", quantity: 2 },
        { order_line_id: "line_2", quantity: 1 },
      ]
      const VALUE = {
        ordered: [
          { order_line_id: "line_1", quantity: 2, total_minor: 2_000 },
          { order_line_id: "line_2", quantity: 1, total_minor: 1_000 },
        ],
        shipping_total_minor: 500,
      }
      const createReturn = (
        order_id: string,
        over: Record<string, unknown> = {}
      ) =>
        service.createReturnRequest({
          store_id: STORE,
          order_id,
          market: "nl",
          lines: [
            { order_line_id: "line_2", quantity: 1 },
            { order_line_id: "line_1", quantity: 2 },
          ],
          reason_code: "damaged",
          idempotency_key: `ret-${order_id}`,
          ordered: ORDERED,
          policy: DEFAULT_RETURN_POLICY,
          policy_source: "default",
          evaluation: evaluateReturn(DEFAULT_RETURN_POLICY, {
            delivered_at: NOW,
            now: NOW,
            reason_code: "damaged",
          }),
          actor: ADMIN,
          ...over,
        } as never)

      it("IR-263 succeededRefundsForGate lists succeeded refunds with their return lines", async () => {
        const o = order()
        expect(await service.succeededRefundsForGate(o, "eur")).toEqual([])
        const ret = (await createReturn(o)).return_request
        const succeed = async (over: Record<string, unknown>, ref: string) => {
          const { refund } = await create(o, over)
          await service.submitRefundForApproval({
            refund_request_id: refund.id,
            store_id: STORE,
            actor: ADMIN,
          })
          await service.beginRefundSubmission({
            refund_request_id: refund.id,
            store_id: STORE,
            attempt: 1,
            governance_key: `refund:${refund.id}:attempt:1`,
            authorization: ALLOW,
            actor: ADMIN,
          })
          await service.recordRefundOutcome({
            refund_request_id: refund.id,
            store_id: STORE,
            attempt: 1,
            answer: {
              source: "lookup",
              lookup: {
                kind: "found",
                refund: {
                  id: ref,
                  status: "succeeded",
                  amount_minor: over.amount_minor as number,
                  currency: "eur",
                },
              },
              now: new Date(),
              settle_ms: 0,
            },
            actor: SYSTEM,
          })
          return refund.id
        }
        await create(o, { amount_minor: 200 }) // requested: not listed
        await succeed({ amount_minor: 495, reason_code: "goodwill" }, "re_g263")
        // The module refunds a return only once received; link it in SQL so
        // the read is pinned without walking the whole return flow.
        const linked = await succeed(
          { amount_minor: 1_000, reason_code: "customer_return" },
          "re_r263"
        )
        await sql(
          `update "refund_request" set "return_request_id" = ? where "id" = ?`,
          [ret.id, linked]
        )
        const rows = await service.succeededRefundsForGate(o, "EUR")
        expect(rows).toHaveLength(2)
        expect(rows).toEqual(
          expect.arrayContaining([
            { amount_minor: 495, reason_code: "goodwill", return_lines: null },
            {
              amount_minor: 1_000,
              reason_code: "customer_return",
              return_lines: expect.arrayContaining([
                expect.objectContaining({
                  order_line_id: "line_2",
                  quantity: 1,
                }),
                expect.objectContaining({
                  order_line_id: "line_1",
                  quantity: 2,
                }),
              ]),
            },
          ])
        )
        expect(await service.succeededRefundsForGate(o, "usd")).toEqual([])
        // A return the refund names but that cannot be read: not "no link".
        await sql(
          `update "return_request" set "deleted_at" = now() where "id" = ?`,
          [ret.id]
        )
        const gone = (await service.succeededRefundsForGate(o, "eur")).find(
          (r) => r.reason_code === "customer_return"
        )
        expect(gone?.return_lines).not.toBeNull()
        expect(Array.isArray(gone?.return_lines)).toBe(false)
        expect(
          (await failure(service.succeededRefundsForGate("bad id!", "eur")))
            .code
        ).toBe("invalid_request")
      })

      it("creates under review with the policy stored, idempotent", async () => {
        const o = order()
        const r = await createReturn(o)
        expect(r.created).toBe(true)
        expect(r.return_request).toMatchObject({
          status: "under_review",
          supplier_return_required: true,
          policy_source: "default",
          evaluation: { legal_rights: "not_decided_by_code" },
        })
        expect(r.return_request.lines.map((l) => l.order_line_id)).toEqual([
          "line_1",
          "line_2",
        ])
        const again = await createReturn(o, {
          lines: [
            { order_line_id: "line_1", quantity: 2 },
            { order_line_id: "line_2", quantity: 1 },
          ],
        })
        expect(again.created).toBe(false)
        expect(
          (await failure(createReturn(o, { reason_code: "other" }))).code
        ).toBe("idempotency_conflict")
        expect(
          (
            await failure(
              createReturn(order(), {
                lines: [
                  { order_line_id: "l", quantity: 1 },
                  { order_line_id: "l", quantity: 1 },
                ],
              })
            )
          ).code
        ).toBe("invalid_request")
        const full = await service.getReturn(r.return_request.id, STORE)
        expect(
          full.transitions.map((t) => [t.to_status, t.actor_type])
        ).toEqual([
          ["requested", "admin"],
          ["under_review", "system"],
        ])
        expect(
          (await failure(service.getReturn(r.return_request.id, "sc_b"))).code
        ).toBe("return_not_found")
      })

      it("authorise needs allow and an admin; supplier RMA before transit; refund after receipt; close after settlement", async () => {
        const o = order()
        const { return_request: r } = await createReturn(o)
        const decide = (
          decision: "authorise" | "reject" | "escalate",
          authorization: Authorization | null,
          actor = ADMIN
        ) =>
          service.decideReturn({
            return_request_id: r.id,
            store_id: STORE,
            decision,
            reason_code: "checked",
            authorization,
            actor,
          })
        expect((await failure(decide("authorise", DENY))).code).toBe(
          "governance_denied"
        )
        expect((await failure(decide("reject", null, SYSTEM))).code).toBe(
          "admin_required"
        )
        expect((await decide("escalate", null)).status).toBe("escalated")
        const auth = await decide("authorise", ALLOW)
        expect(auth).toMatchObject({
          status: "authorised",
          approval_id: "apr_1",
        })
        const advance = (
          to: "in_transit" | "received" | "closed" | "cancelled",
          over: Record<string, unknown> = {}
        ) =>
          service.advanceReturn({
            return_request_id: r.id,
            store_id: STORE,
            to,
            reason_code: "update",
            actor: ADMIN,
            ...over,
          } as never)
        expect((await failure(advance("in_transit"))).code).toBe(
          "supplier_return_ref_required"
        )
        expect((await failure(advance("received"))).code).toBe(
          "invalid_transition"
        )
        // A refund for a return that is not received yet is refused.
        expect(
          (await failure(create(o, { return_request_id: r.id }))).code
        ).toBe("invalid_state")
        expect(
          (await advance("in_transit", { supplier_return_ref: "RMA-1" }))
            .supplier_return_ref
        ).toBe("RMA-1")
        const rec = await advance("received", { evidence_ref: "scan:1" })
        expect(rec.received_at).toBeInstanceOf(Date)
        // IR-W2-109 L2: a return-linked refund without the order's values is refused.
        expect(
          (
            await failure(
              create(o, {
                return_request_id: r.id,
                reason_code: "customer_return",
              })
            )
          ).code
        ).toBe("return_value_required")
        const { refund } = await create(o, {
          return_request_id: r.id,
          reason_code: "customer_return",
          return_value: VALUE,
        })
        expect(refund.return_request_id).toBe(r.id)
        expect((await service.getReturn(r.id, STORE)).refund_request_id).toBe(
          refund.id
        )
        expect(
          (await failure(create(o, { return_request_id: r.id }))).code
        ).toBe("invalid_state")
        expect(
          (await failure(create(order(), { return_request_id: r.id }))).code
        ).toBe("return_not_found")
        expect((await failure(advance("closed"))).code).toBe("invalid_state")
        await service.cancelRefund({
          refund_request_id: refund.id,
          store_id: STORE,
          reason_code: "x",
          actor: ADMIN,
        })
        const closed = await advance("closed")
        expect(closed.status).toBe("closed")
        expect(closed.closed_at).toBeInstanceOf(Date)
      })

      /** Authorise, RMA, in transit, received. */
      const receive = async (id: string) => {
        await service.decideReturn({
          return_request_id: id,
          store_id: STORE,
          decision: "authorise",
          reason_code: "ok",
          authorization: ALLOW,
          actor: ADMIN,
        })
        const go = (to: "in_transit" | "received", over = {}) =>
          service.advanceReturn({
            return_request_id: id,
            store_id: STORE,
            to,
            reason_code: "update",
            actor: ADMIN,
            ...over,
          } as never)
        await go("in_transit", { supplier_return_ref: `RMA-${id}` })
        await go("received", { evidence_ref: `scan:${id}` })
      }
      const refundOf = (
        o: string,
        return_request_id: string,
        amount_minor: number,
        return_value: unknown = VALUE
      ) =>
        create(o, {
          return_request_id,
          amount_minor,
          reason_code: "customer_return",
          return_value,
        })

      describe("B171-11: closing a received return creates its refund", () => {
        const close = (id: string, over: Record<string, unknown> = {}) =>
          service.closeReturn({
            return_request_id: id,
            store_id: STORE,
            reason_code: "done",
            payment: payment(),
            return_value: VALUE,
            actor: ADMIN,
            ...over,
          } as never)
        const refundsOf = async (id: string) =>
          (await sql(
            `select id, amount_minor, status, reason_code, idempotency_key from refund_request where return_request_id = ?`,
            [id]
          )) as {
            id: string
            amount_minor: number
            status: string
            reason_code: string
            idempotency_key: string
          }[]
        const received = async (
          o: string,
          over: Record<string, unknown> = {}
        ) => {
          const { return_request: r } = await createReturn(o, over)
          await receive(r.id)
          return r.id
        }

        it("a full return: one capped refund (lines + shipping) and the close commit together; plain close is refused", async () => {
          const id = await received(order())
          expect(
            (
              await failure(
                service.advanceReturn({
                  return_request_id: id,
                  store_id: STORE,
                  to: "closed",
                  reason_code: "done",
                  actor: ADMIN,
                })
              )
            ).code
          ).toBe("close_needs_refund")
          expect(await refundsOf(id)).toHaveLength(0)
          const out = await close(id)
          expect(out.return_request).toMatchObject({
            status: "closed",
            refund_request_id: out.refund!.id,
          })
          expect(out.return_request.closed_at).toBeInstanceOf(Date)
          const rows = await refundsOf(id)
          expect(rows).toHaveLength(1)
          expect(rows[0]).toMatchObject({
            id: out.refund!.id,
            status: "requested",
            reason_code: "customer_return",
            idempotency_key: `${STORE}:return_close:${id}`,
          })
          expect(Number(rows[0].amount_minor)).toBe(3_500)
          // Double close: refused, still exactly one refund.
          expect((await failure(close(id))).code).toBe("invalid_state")
          expect(await refundsOf(id)).toHaveLength(1)
        })

        it("a partial return refunds only its units, without the shipping", async () => {
          const o = order()
          const id = await received(o, {
            lines: [{ order_line_id: "line_1", quantity: 1 }],
          })
          const out = await close(id)
          expect(out.return_request.status).toBe("closed")
          expect(
            (await refundsOf(id)).map((r) => Number(r.amount_minor))
          ).toEqual([1_000])
        })

        it("nothing of value came back (cap 0): the return closes refund-free", async () => {
          const id = await received(order())
          const out = await close(id, {
            return_value: {
              ordered: VALUE.ordered.map((l) => ({ ...l, total_minor: 0 })),
              shipping_total_minor: 0,
            },
          })
          expect(out.refund).toBeNull()
          expect(out.return_request).toMatchObject({
            status: "closed",
            refund_request_id: null,
          })
          expect(await refundsOf(id)).toHaveLength(0)
        })

        it("a failing refund path closes nothing and leaves no refund (never partial)", async () => {
          const id = await received(order())
          // Captured 3,000 < the return's 3,500: the order room refuses it.
          const e = await failure(
            close(id, { payment: payment({ captured_minor: 3_000 }) })
          )
          expect(e.code).toBe("refund_exceeds_captured")
          expect((await service.getReturn(id, STORE)).status).toBe("received")
          expect(await refundsOf(id)).toHaveLength(0)
          // Unreadable order totals: refused before anything is written.
          expect(
            (
              await failure(
                close(id, {
                  return_value: { ...VALUE, shipping_total_minor: null },
                })
              )
            ).code
          ).toBe("return_value_unreadable")
          expect(await refundsOf(id)).toHaveLength(0)
          // Once the cause is fixed a retry closes with exactly one refund.
          expect((await close(id)).return_request.status).toBe("closed")
          expect(await refundsOf(id)).toHaveLength(1)
        })

        it("concurrent closes: one wins, the other is refused, one refund", async () => {
          const id = await received(order())
          const out = await Promise.allSettled([
            close(id),
            close(id),
            close(id),
          ])
          const ok = out.filter((r) => r.status === "fulfilled")
          const bad = out.filter(
            (r): r is PromiseRejectedResult => r.status === "rejected"
          )
          expect(ok).toHaveLength(1)
          expect(bad.map((r) => r.reason.code)).toEqual([
            "invalid_state",
            "invalid_state",
          ])
          expect(await refundsOf(id)).toHaveLength(1)
        })

        it("a return that already has a refund closes by the old rule (settled first), no second refund", async () => {
          const o = order()
          const id = await received(o)
          const { refund } = await refundOf(o, id, 2_000)
          expect((await failure(close(id))).code).toBe("invalid_state")
          await service.cancelRefund({
            refund_request_id: refund.id,
            store_id: STORE,
            reason_code: "x",
            actor: ADMIN,
          })
          const out = await close(id)
          expect(out.refund).toBeNull()
          expect(out.return_request.status).toBe("closed")
          expect(await refundsOf(id)).toHaveLength(1)
        })
      })

      it("IR-W2-109 M1: shipping is refunded only once every return is back; a pending return does not complete the order", async () => {
        const o = order()
        const { return_request: r1 } = await createReturn(o, {
          lines: [{ order_line_id: "line_1", quantity: 2 }],
          idempotency_key: `r1-${o}`,
        })
        const { return_request: r2 } = await createReturn(o, {
          lines: [{ order_line_id: "line_2", quantity: 1 }],
          idempotency_key: `r2-${o}`,
        })
        await receive(r2.id)
        // R1 is still requested (it may yet be rejected): no shipping on R2.
        const e = await failure(refundOf(o, r2.id, 1_500))
        expect(e).toMatchObject({
          code: "refund_exceeds_return",
          details: { lines_minor: 1_000, shipping_minor: 0, max_minor: 1_000 },
        })
        await refundOf(o, r2.id, 1_000)
        // R1 comes back: it completes the withdrawal and gets the shipping once.
        await receive(r1.id)
        const { refund } = await refundOf(o, r1.id, 2_500)
        expect(refund.amount_minor).toBe(2_500)
      })

      it("IR-W2-109 L1: a rejected earlier return does not shift the line base (no 1-cent drift)", async () => {
        const o = order()
        const value = {
          ordered: [{ order_line_id: "line_3", quantity: 3, total_minor: 100 }],
          shipping_total_minor: 0,
        }
        const ret = (k: string, quantity: number) =>
          createReturn(o, {
            lines: [{ order_line_id: "line_3", quantity }],
            ordered: [{ order_line_id: "line_3", quantity: 3 }],
            idempotency_key: `${k}-${o}`,
          })
        const { return_request: r1 } = await ret("r1", 1)
        const { return_request: r2 } = await ret("r2", 1)
        await receive(r2.id)
        // Old base counted pending R1: 67 - 33 = 34. Now R2 is the first refunded unit: 33.
        expect(
          (await failure(refundOf(o, r2.id, 34, value))) as unknown
        ).toMatchObject({
          code: "refund_exceeds_return",
          details: { max_minor: 33 },
        })
        await refundOf(o, r2.id, 33, value)
        await service.decideReturn({
          return_request_id: r1.id,
          store_id: STORE,
          decision: "reject",
          reason_code: "not_returned",
          authorization: null,
          actor: ADMIN,
        })
        const { return_request: r3 } = await ret("r3", 2)
        await receive(r3.id)
        expect(
          (await failure(refundOf(o, r3.id, 68, value))) as unknown
        ).toMatchObject({
          code: "refund_exceeds_return",
          details: { max_minor: 67 },
        })
        // 33 + 67 = the line total exactly.
        await refundOf(o, r3.id, 67, value)
      })

      it("IR-W2-109 L3: shipping refunds across the order never exceed the shipping paid (goodwill counted)", async () => {
        const o = order()
        // Goodwill refund of 2.00 (no return link) before the full return.
        await create(o, { amount_minor: 200, reason_code: "goodwill" })
        const { return_request: r } = await createReturn(o, {
          idempotency_key: `full-${o}`,
        })
        await receive(r.id)
        expect(
          (await failure(refundOf(o, r.id, 3_500))) as unknown
        ).toMatchObject({
          code: "refund_exceeds_return",
          details: {
            lines_minor: 3_000,
            shipping_minor: 300,
            max_minor: 3_300,
          },
        })
        const { refund } = await refundOf(o, r.id, 3_300)
        expect(refund.amount_minor).toBe(3_300)
      })

      it("B125-07: supplier-cancelled lines count as returned once the customer got the cancel refund", async () => {
        const withCancelled = {
          ...VALUE,
          cancelled: [{ order_line_id: "line_2", quantity: 1 }],
        }
        const returnLine1 = async (o: string) => {
          const { return_request: r } = await createReturn(o, {
            lines: [{ order_line_id: "line_1", quantity: 2 }],
            idempotency_key: `c-${o}`,
          })
          await receive(r.id)
          return r
        }
        // No order_cancelled refund yet: the cancelled line is ignored, so
        // returning line_1 is a partial withdrawal (no shipping).
        const o1 = order()
        const r1 = await returnLine1(o1)
        expect(
          (await failure(refundOf(o1, r1.id, 2_500, withCancelled))) as unknown
        ).toMatchObject({
          code: "refund_exceeds_return",
          details: { lines_minor: 2_000, shipping_minor: 0, max_minor: 2_000 },
        })
        // The supplier cancelled line_2 and the customer got its 10.00 back:
        // returning line_1 now completes the withdrawal, shipping included.
        const o2 = order()
        await create(o2, {
          amount_minor: 1_000,
          reason_code: "order_cancelled",
        })
        const r2 = await returnLine1(o2)
        expect(
          (await failure(refundOf(o2, r2.id, 2_501, withCancelled))) as unknown
        ).toMatchObject({
          code: "refund_exceeds_return",
          details: {
            lines_minor: 2_000,
            shipping_minor: 500,
            max_minor: 2_500,
          },
        })
        const { refund } = await refundOf(o2, r2.id, 2_500, withCancelled)
        expect(refund.amount_minor).toBe(2_500)
      })

      it("B165-06: a supplier-cancelled line counts as returned for the shipping; idempotent; never above the cap", async () => {
        const o = order()
        // line_2 (10.00) cancelled by the supplier and refunded in full.
        await create(o, { amount_minor: 1_000, reason_code: "order_cancelled" })
        const { return_request: r } = await createReturn(o, {
          lines: [{ order_line_id: "line_1", quantity: 2 }],
          idempotency_key: `b16506-${o}`,
        })
        await receive(r.id)
        const value = {
          ...VALUE,
          cancelled: [{ order_line_id: "line_2", quantity: 1 }],
        }
        // Without the cancellation: lines only.
        expect(
          (await failure(refundOf(o, r.id, 2_500))) as unknown
        ).toMatchObject({
          code: "refund_exceeds_return",
          details: { lines_minor: 2_000, shipping_minor: 0, max_minor: 2_000 },
        })
        // With it: lines plus the whole shipping, and not one cent more.
        expect(
          (await failure(refundOf(o, r.id, 2_501, value))) as unknown
        ).toMatchObject({
          code: "refund_exceeds_return",
          details: {
            lines_minor: 2_000,
            shipping_minor: 500,
            max_minor: 2_500,
          },
        })
        const key = `b16506-refund-${o}`
        const first = await create(o, {
          return_request_id: r.id,
          amount_minor: 2_500,
          reason_code: "customer_return",
          return_value: value,
          idempotency_key: key,
        })
        expect(first.refund.amount_minor).toBe(2_500)
        // Same request again: the same refund, nothing new.
        const again = await create(o, {
          return_request_id: r.id,
          amount_minor: 2_500,
          reason_code: "customer_return",
          return_value: value,
          idempotency_key: key,
        })
        expect(again.created).toBe(false)
        expect(again.refund.id).toBe(first.refund.id)
        // A second refund for the same return is refused.
        expect((await failure(refundOf(o, r.id, 1, value))).code).toBe(
          "invalid_state"
        )
      })

      it("IR-W2-109 L2: a return without the order's quantities is refused", async () => {
        expect(
          (await failure(createReturn(order(), { ordered: undefined }))).code
        ).toBe("ordered_required")
      })

      it("a return without a supplier RMA requirement goes in transit directly; withdrawal cancels", async () => {
        const policy = {
          ...DEFAULT_RETURN_POLICY,
          supplier_requirements: {
            ...DEFAULT_RETURN_POLICY.supplier_requirements,
            rma_required: false,
          },
        }
        const { return_request: r } = await createReturn(order(), { policy })
        await service.decideReturn({
          return_request_id: r.id,
          store_id: STORE,
          decision: "authorise",
          reason_code: "ok",
          authorization: ALLOW,
          actor: ADMIN,
        })
        const t = await service.advanceReturn({
          return_request_id: r.id,
          store_id: STORE,
          to: "in_transit",
          reason_code: "shipped",
          actor: ADMIN,
        })
        expect(t.status).toBe("in_transit")
        const { return_request: w } = await createReturn(order())
        await service.decideReturn({
          return_request_id: w.id,
          store_id: STORE,
          decision: "authorise",
          reason_code: "ok",
          authorization: ALLOW,
          actor: ADMIN,
        })
        expect(
          (
            await service.advanceReturn({
              return_request_id: w.id,
              store_id: STORE,
              to: "cancelled",
              reason_code: "customer_withdrew",
              actor: ADMIN,
            })
          ).status
        ).toBe("cancelled")
        expect(
          (
            await failure(
              service.advanceReturn({
                return_request_id: w.id,
                store_id: STORE,
                to: "bogus" as never,
                reason_code: "x",
                actor: ADMIN,
              })
            )
          ).code
        ).toBe("invalid_request")
        expect(
          (
            await service.listReturns({ store_id: STORE, status: "cancelled" })
          ).map((x) => x.id)
        ).toContain(w.id)
        expect(
          (
            await failure(
              service.listReturns({ store_id: STORE, status: "bogus" as never })
            )
          ).code
        ).toBe("invalid_request")
      })
    })

    describe("risk assessments", () => {
      it("stores a result once per facts and links the exception", async () => {
        const o = order()
        const result = assessOrderRisk({
          order_id: o,
          order_total_minor: 90_000,
          currency: "eur",
          billing_country: "BE",
          shipping_country: "NL",
          orders_in_window: 1,
          failed_payment_attempts: 0,
        })
        const a = await service.recordRiskAssessment({
          store_id: STORE,
          result,
          actor: SYSTEM,
        })
        expect(a.created).toBe(true)
        expect(a.assessment).toMatchObject({
          decision: "risk_review",
          score: 60,
          reasons: ["address_mismatch", "high_value"],
        })
        const b = await service.recordRiskAssessment({
          store_id: STORE,
          result,
          actor: SYSTEM,
        })
        expect(b).toEqual({ assessment: a.assessment, created: false })
        const linked = await service.linkRiskException({
          assessment_id: a.assessment.id,
          store_id: STORE,
          exception_id: "opsexc_1",
        })
        expect(linked.exception_id).toBe("opsexc_1")
        expect(
          (
            await failure(
              service.linkRiskException({
                assessment_id: a.assessment.id,
                store_id: STORE,
                exception_id: "opsexc_2",
              })
            )
          ).code
        ).toBe("risk_assessment_not_found")
        expect(
          (await service.listRiskResults({ store_id: STORE, order_id: o })).map(
            (x) => x.id
          )
        ).toEqual([a.assessment.id])
        expect(
          await service.listRiskResults({ store_id: "sc_b", order_id: o })
        ).toEqual([])
        expect(
          (
            await failure(
              service.recordRiskAssessment({
                store_id: STORE,
                result: { ...result, rule_version: "x" } as never,
                actor: SYSTEM,
              })
            )
          ).code
        ).toBe("invalid_request")
      })
    })

    describe("AG-015-07 list filters and store scope", () => {
      it("lists refunds and returns by store, order and status, and refuses an unknown status", async () => {
        const o1 = order()
        const o2 = order()
        const { refund: r1 } = await create(o1)
        await create(o2)
        await service.cancelRefund({
          refund_request_id: r1.id,
          store_id: STORE,
          reason_code: "operator",
          actor: ADMIN,
        } as never)
        expect((await service.listRefunds({ store_id: STORE })).length).toBe(2)
        expect(
          (await service.listRefunds({ store_id: STORE, order_id: o1 })).map(
            (r) => r.id
          )
        ).toEqual([r1.id])
        expect(
          (
            await service.listRefunds({ store_id: STORE, status: "cancelled" })
          ).map((r) => r.id)
        ).toEqual([r1.id])
        expect(
          await service.listRefunds({ store_id: "sc_b", order_id: o1 })
        ).toEqual([])
        expect(
          (
            await failure(
              service.listRefunds({ store_id: STORE, status: "x" as never })
            )
          ).code
        ).toBe("invalid_request")
        expect(
          (
            await failure(
              service.listReturns({ store_id: STORE, status: "x" as never })
            )
          ).code
        ).toBe("invalid_request")
        expect(
          (await failure(service.listRefunds({ store_id: "bad id!" }))).code
        ).toBe("invalid_request")
        expect(await service.listReturns({ store_id: "sc_b" })).toEqual([])
      })
    })
  },
})
