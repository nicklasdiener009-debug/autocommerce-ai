import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import Stripe from "stripe"
import { applyTestEnv, TEST_ENV, WEBHOOK_PATH } from "../helpers"
import { createPaidOrder } from "./helpers/paid-order"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import { OPS_EXCEPTION_MODULE } from "../../src/modules/ops-exception"

/**
 * Stripe disputes in the finance ledger (B157-02, money audit G1), against a
 * real database. The order is the paid-order fixture (SIMULATED payment
 * relabelled to our Stripe provider) with a payment intent id in its payment
 * data, which is where authorizePayment puts it. Events are signed locally
 * (FIXTURE: proves our code, not Stripe's).
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

const STORE = "sc_dispute_store"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seq = 0
    const ok = { validateStatus: () => true }

    beforeEach(() => {
      container = getContainer()
    })

    const deliver = (
      type: string,
      dispute: Record<string, unknown>,
      eventId = `evt_test_dispute_${Date.now()}_${++seq}`
    ) => {
      const payload = JSON.stringify({
        id: eventId,
        object: "event",
        type,
        livemode: false,
        api_version: "2026-11-18.endive",
        created: Math.floor(Date.now() / 1000),
        data: { object: dispute },
      })
      const header = Stripe.webhooks.generateTestHeaderString({
        payload,
        secret: TEST_ENV.STRIPE_WEBHOOK_SECRET,
      })
      return api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
    }

    async function disputedOrder(pi: string) {
      const o = await createPaidOrder(container, STORE, {
        capture: 50,
        asStripeCheckout: true,
      })
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      await pg.raw(
        `update payment set data = jsonb_build_object('payment_intent_id', ?::text)
         where payment_collection_id = (select payment_collection_id from order_payment_collection where order_id = ?)`,
        [pi, o.order_id]
      )
      return o
    }

    const dispute = (
      id: string,
      pi: string,
      extra: Record<string, unknown> = {}
    ) => ({
      id,
      object: "dispute",
      amount: 5000,
      currency: "eur",
      charge: "ch_test_dispute",
      payment_intent: pi,
      status: "needs_response",
      reason: "fraudulent",
      livemode: false,
      created: 1765000000,
      ...extra,
    })

    const ledger = () => container.resolve(FINANCE_LEDGER_MODULE) as any
    const rowsOf = async (order_id: string) =>
      (
        (await ledger().listEntries({ store_id: STORE, order_id, limit: 200 }))
          .entries as any[]
      ).filter(
        (e) => e.kind === "chargeback" || e.kind === "chargeback_reversal"
      )
    const exceptionsOf = async (order_id: string) =>
      (
        await (container.resolve(OPS_EXCEPTION_MODULE) as any).list({
          store_id: STORE,
          limit: 200,
        })
      ).exceptions.filter((e: any) => e.order_id === order_id)

    it("created books one chargeback and one exception; a replay and a new event id add nothing", async () => {
      const pi = `pi_test_disp_a_${Date.now()}`
      const o = await disputedOrder(pi)
      const d = dispute(`dp_test_a_${Date.now()}`, pi)

      const first = await deliver(
        "charge.dispute.created",
        d,
        `evt_test_da_${Date.now()}`
      )
      expect(first.status).toBe(200)
      // Stripe redelivers the same event id: deduped by the event claim
      const again = await deliver(
        "charge.dispute.created",
        d,
        JSON.parse(String(first.config.data)).id
      )
      expect(again.status).toBe(200)
      expect(again.data).toEqual({ received: true, duplicate: true })
      // a second event about the same dispute: deduped by the ledger key
      expect((await deliver("charge.dispute.created", d)).status).toBe(200)

      const rows = await rowsOf(o.order_id)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        kind: "chargeback",
        amount_minor: -5000,
        currency: "eur",
        status: "confirmed",
        source: "stripe_test",
        source_ref: d.id,
        idempotency_key: `${STORE}:chargeback:${d.id}:v1`,
      })
      const ex = await exceptionsOf(o.order_id)
      expect(ex).toHaveLength(1)
      expect(ex[0]).toMatchObject({
        kind: "payment_uncertain",
        severity: "high",
        subject_type: "stripe_dispute",
        subject_id: d.id,
        reason_code: "stripe_dispute_opened",
      })
      // never an automatic refund
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      const refunds = await pg.raw(
        `select count(*)::int as n from refund r join payment p on p.id = r.payment_id
         where p.payment_collection_id = (select payment_collection_id from order_payment_collection where order_id = ?)`,
        [o.order_id]
      )
      expect(refunds.rows[0].n).toBe(0)
    })

    it("closed won adds one reversal (net zero); closed replayed adds nothing", async () => {
      const pi = `pi_test_disp_b_${Date.now()}`
      const o = await disputedOrder(pi)
      const d = dispute(`dp_test_b_${Date.now()}`, pi)
      expect((await deliver("charge.dispute.created", d)).status).toBe(200)
      const won = { ...d, status: "won" }
      expect((await deliver("charge.dispute.closed", won)).status).toBe(200)
      expect((await deliver("charge.dispute.closed", won)).status).toBe(200)

      const rows = await rowsOf(o.order_id)
      expect(rows.map((r) => [r.kind, Number(r.amount_minor)]).sort()).toEqual([
        ["chargeback", -5000],
        ["chargeback_reversal", 5000],
      ])
      expect(await exceptionsOf(o.order_id)).toHaveLength(1)
    })

    it("closed lost without a created event books the chargeback only", async () => {
      const pi = `pi_test_disp_c_${Date.now()}`
      const o = await disputedOrder(pi)
      const d = dispute(`dp_test_c_${Date.now()}`, pi, { status: "lost" })
      expect((await deliver("charge.dispute.closed", d)).status).toBe(200)
      const rows = await rowsOf(o.order_id)
      expect(rows.map((r) => [r.kind, Number(r.amount_minor)])).toEqual([
        ["chargeback", -5000],
      ])
    })

    it("an inquiry opens the exception and books no money; an unknown intent is ignored", async () => {
      const pi = `pi_test_disp_d_${Date.now()}`
      const o = await disputedOrder(pi)
      const inquiry = dispute(`dp_test_d_${Date.now()}`, pi, {
        status: "warning_needs_response",
      })
      expect((await deliver("charge.dispute.created", inquiry)).status).toBe(
        200
      )
      expect(await rowsOf(o.order_id)).toHaveLength(0)
      expect(await exceptionsOf(o.order_id)).toHaveLength(1)

      const orphan = dispute(
        `dp_test_e_${Date.now()}`,
        `pi_test_unknown_${Date.now()}`
      )
      expect((await deliver("charge.dispute.created", orphan)).status).toBe(200)
      const all = (
        await ledger().listEntries({ store_id: STORE, limit: 200 })
      ).entries.filter((e: any) => e.source_ref === orphan.id)
      expect(all).toHaveLength(0)
    })

    it("inquiry -> funds_withdrawn books once when the money moves; closed lost adds nothing (IR-W2-173 M1)", async () => {
      const pi = `pi_test_disp_g_${Date.now()}`
      const o = await disputedOrder(pi)
      const d = dispute(`dp_test_g_${Date.now()}`, pi, {
        status: "warning_needs_response",
      })
      expect((await deliver("charge.dispute.created", d)).status).toBe(200)
      expect(await rowsOf(o.order_id)).toHaveLength(0)

      const withdrawn = { ...d, status: "needs_response" }
      expect(
        (await deliver("charge.dispute.funds_withdrawn", withdrawn)).status
      ).toBe(200)
      expect(
        (await deliver("charge.dispute.funds_withdrawn", withdrawn)).status
      ).toBe(200)
      let rows = await rowsOf(o.order_id)
      expect(rows.map((r) => [r.kind, Number(r.amount_minor)])).toEqual([
        ["chargeback", -5000],
      ])

      expect(
        (await deliver("charge.dispute.closed", { ...d, status: "lost" }))
          .status
      ).toBe(200)
      rows = await rowsOf(o.order_id)
      expect(rows).toHaveLength(1)
      expect(await exceptionsOf(o.order_id)).toHaveLength(1)
    })

    it("funds_reinstated then closed won: one reversal, net zero", async () => {
      const pi = `pi_test_disp_h_${Date.now()}`
      const o = await disputedOrder(pi)
      const d = dispute(`dp_test_h_${Date.now()}`, pi)
      expect((await deliver("charge.dispute.created", d)).status).toBe(200)
      expect(
        (
          await deliver("charge.dispute.funds_reinstated", {
            ...d,
            status: "under_review",
          })
        ).status
      ).toBe(200)
      expect(
        (await deliver("charge.dispute.closed", { ...d, status: "won" })).status
      ).toBe(200)
      const rows = await rowsOf(o.order_id)
      expect(rows.map((r) => [r.kind, Number(r.amount_minor)]).sort()).toEqual([
        ["chargeback", -5000],
        ["chargeback_reversal", 5000],
      ])
    })

    it("closed with another amount keeps the first row and opens a finance exception (IR-W2-173 L1)", async () => {
      const pi = `pi_test_disp_i_${Date.now()}`
      const o = await disputedOrder(pi)
      const d = dispute(`dp_test_i_${Date.now()}`, pi)
      expect((await deliver("charge.dispute.created", d)).status).toBe(200)
      expect(
        (
          await deliver("charge.dispute.closed", {
            ...d,
            status: "lost",
            amount: 3000,
          })
        ).status
      ).toBe(200)
      const rows = await rowsOf(o.order_id)
      expect(rows.map((r) => Number(r.amount_minor))).toEqual([-5000])
      const ex = await exceptionsOf(o.order_id)
      expect(ex.map((e: any) => e.reason_code).sort()).toEqual([
        "stripe_dispute_amount_conflict",
        "stripe_dispute_opened",
      ])
    })

    it("a live-mode dispute is refused with 503 (Stripe redelivers) and books nothing", async () => {
      const pi = `pi_test_disp_f_${Date.now()}`
      const o = await disputedOrder(pi)
      const d = dispute(`dp_test_f_${Date.now()}`, pi, { livemode: true })
      // B139-01 / IR-W2-152 M1 (B163-04): never ack-and-drop a live dispute.
      expect((await deliver("charge.dispute.created", d)).status).toBe(503)
      expect(await rowsOf(o.order_id)).toHaveLength(0)
      expect(await exceptionsOf(o.order_id)).toHaveLength(0)
    })
  },
})
