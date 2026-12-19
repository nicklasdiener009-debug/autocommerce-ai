import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  TEST_EMAIL,
  TEST_ENV,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../src/lib/ops/exception-port"
import {
  GOVERNANCE_PORT_KEY,
  type Authorization,
  type AuthorizeRequest,
  type GovernancePort,
} from "../../src/lib/ops/governance-port"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"

/**
 * B167-02: a refund Stripe fails AFTER we sent it, end to end on the real
 * database. The order is paid and refunded through the real stripe-checkout
 * provider and refund executor against the local Stripe FIXTURE server; the
 * fixture then fails the refund (as the bank or card issuer does) and a
 * locally signed `refund.failed` / `refund.updated` / `charge.refund.updated`
 * reaches the real webhook guard. Covers: pending -> failed, succeeded ->
 * failed with the ledger booking corrected to zero, duplicate and concurrent
 * deliveries, concurrent admin retries (one Stripe refund), and a refund that
 * Stripe failed because of a dispute (no retry while the chargeback stands).
 *
 * FIXTURE: proves our code against Stripe's wire format, not Stripe.
 */

applyTestEnv()
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "10000"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/post-purchase"
const stripe = new StripeFixtureServer()

beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

class AllowGovernance implements GovernancePort {
  calls: AuthorizeRequest[] = []
  confirms: { key: string; status: string; amount_minor?: number }[] = []
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
    return {
      decision: "allow",
      policy_version: "fake-v1",
      reservation_id: "r1",
    }
  }
  async confirm(
    ref: { idempotency_key: string },
    o: { status: string; amount_minor?: number }
  ) {
    this.confirms.push({ key: ref.idempotency_key, ...o })
  }
  async isPaused() {
    return false
  }
}

// Refund-side ledger entries only: the paid order also carries its
// customer_capture_ref (F-03), which these refund checks must not count.
const refundEntries = (entries: any[]) =>
  entries.filter((e) => e.kind !== "customer_capture_ref")

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let seed: SeedResult
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let governance = new AllowGovernance()
    let exceptions = new RecordingExceptionPort()
    let keyN = 0
    const ok = { validateStatus: () => true }
    const shop = () => ({
      headers: { "x-publishable-api-key": seed.publishable_key },
    })
    const sget = (p: string) => api.get(p, { ...ok, ...shop() })
    const spost = (p: string, b: unknown = {}) =>
      api.post(p, b, { ...ok, ...shop() })
    const aget = (p: string) => api.get(`${BASE}${p}`, { ...ok, ...admin })
    const apost = (p: string, b: unknown) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...admin })
    const deliver = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
    const store = () => seed.sales_channel_id
    // Order-ops also opens exceptions for the new order (no supplier): only
    // the refund's own are checked here.
    const refundExceptions = () =>
      exceptions.opened
        .filter((e) => e.subject_id?.startsWith("pprfd_"))
        .map((e) => [e.kind, e.subject_id])
    const refundCalls = (method: string) =>
      stripe.calls.filter(
        (c) => c.path === "/v1/refunds" && c.method === method
      )

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
    })

    beforeEach(async () => {
      container = getContainer()
      stripe.reset()
      governance = new AllowGovernance()
      exceptions = new RecordingExceptionPort()
      container.register(GOVERNANCE_PORT_KEY, asValue(governance))
      container.register(EXCEPTION_PORT_KEY, asValue(exceptions))
      // REFUND_EXECUTOR_KEY and ORDER_PAYMENT_FACTS_KEY are NOT bound: the
      // real Stripe executor and the real stripe-checkout payment facts run.
      const users = container.resolve(Modules.USER)
      const [user] = await users.listUsers({
        email: "stripe-fixture@example.test",
      })
      const u =
        user ??
        (await users.createUsers({ email: "stripe-fixture@example.test" }))
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: u.id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: u.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
    })

    async function variantId(sku: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku },
      })
      return data[0].id as string
    }

    /** Cart -> Checkout Session (SDK -> fixture) -> paid -> signed webhook -> order. */
    async function stripePaidOrder() {
      const cart = await spost("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(cart.status).toBe(200)
      const cartId = cart.data.cart.id as string
      expect(
        (
          await spost(`/store/carts/${cartId}/line-items`, {
            variant_id: await variantId("DEMO-MUG-STD"),
            quantity: 2,
          })
        ).status
      ).toBe(200)
      expect(
        (
          await spost(`/store/carts/${cartId}`, {
            email: TEST_EMAIL,
            shipping_address: NL_ADDRESS,
            billing_address: NL_ADDRESS,
          })
        ).status
      ).toBe(200)
      const opts = await sget(`/store/shipping-options?cart_id=${cartId}`)
      expect(
        (
          await spost(`/store/carts/${cartId}/shipping-methods`, {
            option_id: opts.data.shipping_options[0].id,
          })
        ).status
      ).toBe(200)
      const started = await spost(`/store/ac/checkout/${cartId}/start`)
      expect(started.status).toBe(200)
      const creates = stripe.calls.filter(
        (c) => c.method === "POST" && c.path === "/v1/checkout/sessions"
      )
      expect(creates).toHaveLength(1)
      expect(creates[0].idempotencyKey).toBeTruthy()
      const csId = [...stripe.sessions.keys()][0]
      const session = stripe.markPaid(csId)
      const { payload, header } = signedEvent(
        "checkout.session.completed",
        session
      )
      expect((await deliver(payload, header)).status).toBe(200)
      const [link] = await waitFor(async () => {
        const l = await ordersForCart(container, cartId)
        return l.length ? l : null
      })
      const order_id = link.order_id as string
      // The payment is captured (Checkout Sessions capture automatically) and
      // carries the fixture's PaymentIntent.
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const payment = await waitFor(async () => {
        const { data } = await query.graph({
          entity: "order",
          fields: [
            "payment_collections.payments.provider_id",
            "payment_collections.payments.captured_at",
            "payment_collections.payments.amount",
            "payment_collections.payments.data",
          ],
          filters: { id: order_id },
        })
        const p = data[0]?.payment_collections?.[0]?.payments?.[0]
        return p?.captured_at ? p : null
      })
      return {
        order_id,
        payment,
        pi: session.payment_intent as string,
        amount: session.amount_total,
      }
    }

    const refundBody = (order_id: string, amount_minor: number) => ({
      store_id: store(),
      order_id,
      amount_minor,
      currency: "eur",
      reason_code: "damaged",
      idempotency_key: `fixture-key-${Date.now()}-${++keyN}`,
    })

    const ledger = () => container.resolve(FINANCE_LEDGER_MODULE) as any
    const refundRows = async (order_id: string) =>
      refundEntries(
        (
          await ledger().listEntries({
            store_id: store(),
            order_id,
            limit: 200,
          })
        ).entries
      )
    /** Net of the refund side of the ledger (entries plus corrections). */
    const refundNet = async (order_id: string) =>
      (await refundRows(order_id))
        .filter(
          (e: any) =>
            e.kind === "customer_refund_ref" || e.kind === "correction"
        )
        .reduce((a: number, e: any) => a + e.amount_minor, 0)
    const getRefund = async (id: string) =>
      (await aget(`/refunds/${id}?store_id=${store()}`)).data.refund
    const refundEvent = (
      type: string,
      refund: Record<string, unknown>,
      id = `evt_test_rf_${Date.now()}_${++keyN}`
    ) => signedEvent(type, refund as any, { id })
    const send = (
      type: string,
      refund: Record<string, unknown>,
      id?: string
    ) => {
      const { payload, header } = refundEvent(type, refund, id)
      return deliver(payload, header)
    }
    const failedExceptions = (id: string) =>
      exceptions.opened.filter(
        (e) => e.kind === "refund_failed" && e.subject_id === id
      )

    async function refundedOrder(amount_minor: number) {
      const o = await stripePaidOrder()
      const created = await apost(
        "/refunds",
        refundBody(o.order_id, amount_minor)
      )
      expect(created.status).toBe(201)
      const id = created.data.refund.id as string
      const ex = await apost(`/refunds/${id}/execute`, { store_id: store() })
      expect(ex.status).toBe(200)
      const re = [...stripe.refunds.values()].find(
        (r) => r.metadata.ac_refund_request_id === id
      )!
      return { ...o, id, ex: ex.data, re }
    }

    it("a booked refund that Stripe fails later is failed once, its booking corrected to zero, and one retry sends exactly one new refund", async () => {
      const { order_id, id, ex, re } = await refundedOrder(1_000)
      expect(ex).toMatchObject({ attempt: 1, outcome: "succeeded" })
      expect(await refundNet(order_id)).toBe(-1_000)

      const failed = stripe.failRefund(re.id, "expired_or_canceled_card")
      const first = await send("refund.failed", failed)
      expect(first.status).toBe(200)
      // Stripe redelivers the same event id: deduped by the event claim.
      const again = await send(
        "refund.failed",
        failed,
        JSON.parse(String(first.config.data)).id
      )
      expect(again.data).toEqual({ received: true, duplicate: true })
      // The companion events about the same refund (new ids, in parallel).
      const companions = await Promise.all([
        send("charge.refund.updated", failed),
        send("refund.updated", failed),
      ])
      expect(companions.map((r) => r.status)).toEqual([200, 200])

      const r = await getRefund(id)
      expect(r).toMatchObject({
        status: "failed",
        attempt: 1,
        attempt_state: "failed",
        outcome_code: "provider_failed_after_success",
        provider_refund_id: re.id,
        ledger_entry_id: null,
      })
      expect(
        r.transitions.filter((t: any) => t.from_status === "succeeded")
      ).toHaveLength(1)
      // Ledger: the booking and one correction that nets it to zero.
      const rows = await refundRows(order_id)
      expect(rows).toHaveLength(2)
      expect(rows.map((e: any) => [e.kind, e.amount_minor]).sort()).toEqual([
        ["correction", 1_000],
        ["customer_refund_ref", -1_000],
      ])
      expect(await refundNet(order_id)).toBe(0)
      const exc = failedExceptions(id)
      expect(exc).toHaveLength(1)
      expect(exc[0]).toMatchObject({
        severity: "critical",
        reason_code: "provider_failed_after_success",
        dedupe_key: `refund_failed:${id}:a1`,
      })
      // Execute without retry is refused; reconcile changes nothing.
      expect(
        (await apost(`/refunds/${id}/execute`, { store_id: store() })).data.code
      ).toBe("invalid_state")
      expect(
        (await apost(`/refunds/${id}/reconcile`, { store_id: store() })).status
      ).toBe(200)
      expect(await refundRows(order_id)).toHaveLength(2)

      // Two admins retry at the same time: one new attempt, one Stripe refund.
      const before = refundCalls("POST").length
      const retries = await Promise.all([
        apost(`/refunds/${id}/retry`, { store_id: store() }),
        apost(`/refunds/${id}/retry`, { store_id: store() }),
      ])
      const statuses = retries.map((x) => x.status).sort()
      expect(statuses[0]).toBe(200)
      expect(statuses[1]).toBe(409)
      const posts = refundCalls("POST").slice(before)
      expect(new Set(posts.map((c) => c.idempotencyKey))).toEqual(
        new Set([`ac-refund:${id}:a2`])
      )
      const live = [...stripe.refunds.values()].filter(
        (x) =>
          x.metadata.ac_refund_request_id === id && x.status === "succeeded"
      )
      expect(live).toHaveLength(1)
      const after = await getRefund(id)
      expect(after).toMatchObject({
        status: "succeeded",
        attempt: 2,
        provider_refund_id: live[0].id,
      })
      expect(after.ledger_entry_id).toBeTruthy()
      // A third retry is refused, and the old attempt's event changes nothing.
      expect(
        (await apost(`/refunds/${id}/retry`, { store_id: store() })).status
      ).toBe(409)
      expect((await send("refund.failed", failed)).status).toBe(200)
      expect((await getRefund(id)).status).toBe("succeeded")
      // Ledger: old pair at zero, the retry's own booking once.
      const final = await refundRows(order_id)
      expect(final).toHaveLength(3)
      expect(await refundNet(order_id)).toBe(-1_000)
      expect(
        final.filter((e: any) => e.source_ref === `stripe_test:${live[0].id}`)
      ).toHaveLength(1)
    })

    it("a pending refund that Stripe fails is recorded failed with an exception and books nothing", async () => {
      stripe.refundMode = { kind: "pending" }
      const { order_id, id, ex, re } = await refundedOrder(600)
      stripe.refundMode = { kind: "ok" }
      expect(ex).toMatchObject({
        outcome: "pending",
        refund: { status: "submitted" },
      })
      expect(failedExceptions(id)).toHaveLength(0)

      // A pending update is left to the sweep: nothing changes.
      expect((await send("charge.refund.updated", { ...re })).status).toBe(200)
      expect((await getRefund(id)).status).toBe("submitted")

      const failed = stripe.failRefund(re.id, "declined")
      const res = await Promise.all([
        send("charge.refund.updated", failed),
        send("refund.failed", failed),
      ])
      expect(res.map((x) => x.status)).toEqual([200, 200])
      const r = await getRefund(id)
      expect(r).toMatchObject({
        status: "failed",
        attempt_state: "failed",
        outcome_code: "provider_failed",
        provider_refund_id: re.id,
      })
      expect(
        r.transitions.filter((t: any) => t.to_status === "failed")
      ).toHaveLength(1)
      const exc = failedExceptions(id)
      expect(exc).toHaveLength(1)
      expect(exc[0]).toMatchObject({ severity: "high" })
      expect(await refundRows(order_id)).toHaveLength(0)
      // A failed refund holds its amount: no new refund over the capture.
      expect(governance.confirms[governance.confirms.length - 1]).toMatchObject(
        { status: "failed" }
      )
    })

    it("a refund Stripe fails because of a dispute is not retried while the chargeback stands, and is after it is reinstated", async () => {
      stripe.refundMode = { kind: "pending" }
      const { order_id, id, re, pi } = await refundedOrder(800)
      stripe.refundMode = { kind: "ok" }
      const dispute = {
        id: `dp_test_rf_${Date.now()}`,
        object: "dispute",
        amount: 800,
        currency: "eur",
        charge: "ch_test_rf",
        payment_intent: pi,
        status: "needs_response",
        reason: "fraudulent",
        livemode: false,
        created: Math.floor(Date.now() / 1000),
      }
      expect(
        (
          await deliver(
            ...(Object.values(
              signedEvent("charge.dispute.funds_withdrawn", dispute as any)
            ) as [string, string])
          )
        ).status
      ).toBe(200)
      const failed = stripe.failRefund(
        re.id,
        "charge_for_pending_refund_disputed"
      )
      expect((await send("refund.failed", failed)).status).toBe(200)
      expect(await getRefund(id)).toMatchObject({ status: "failed" })
      expect(failedExceptions(id)[0].evidence).toMatchObject({
        failure_reason: "charge_for_pending_refund_disputed",
      })

      const before = refundCalls("POST").length
      const blocked = await apost(`/refunds/${id}/retry`, { store_id: store() })
      expect(blocked.status).toBe(409)
      expect(blocked.data.code).toBe("order_disputed")
      expect(refundCalls("POST").length).toBe(before)
      expect((await getRefund(id)).status).toBe("failed")

      // Dispute won: funds reinstated, the chargeback pair nets to zero.
      expect(
        (
          await deliver(
            ...(Object.values(
              signedEvent("charge.dispute.funds_reinstated", {
                ...dispute,
                status: "won",
              } as any)
            ) as [string, string])
          )
        ).status
      ).toBe(200)
      const ok2 = await apost(`/refunds/${id}/retry`, { store_id: store() })
      expect(ok2.status).toBe(200)
      expect(ok2.data).toMatchObject({ attempt: 2, outcome: "succeeded" })
      expect(refundCalls("POST").length).toBe(before + 1)
      const all = (
        await ledger().listEntries({ store_id: store(), order_id, limit: 200 })
      ).entries as any[]
      const byKind = (k: string) =>
        all.filter((e) => e.kind === k).map((e) => e.amount_minor)
      expect(byKind("chargeback")).toEqual([-800])
      expect(byKind("chargeback_reversal")).toEqual([800])
      expect(byKind("customer_refund_ref")).toEqual([-800])
      expect(byKind("correction")).toEqual([])
    })
  },
})
