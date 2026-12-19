import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  bindMarginFloorFixture,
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
import { REFUND_LEDGER_SOURCE } from "../../src/lib/post-purchase/refunds"

/**
 * Stripe money paths end to end without a Stripe key (AG-015-35).
 *
 * The order is paid through the real `stripe-checkout` provider: the Checkout
 * Session is created through the real `stripe` SDK against the local FIXTURE
 * server, a locally signed `checkout.session.completed` completes the cart,
 * and the provider records the PaymentIntent. The refund then runs through
 * the post-purchase routes with the REAL Stripe refund executor (no bound
 * test executor), the per-order money lock and the real finance ledger.
 * Governance and exceptions are fake ports (their own specs cover them).
 *
 * FIXTURE: proves our code against Stripe's wire format, not Stripe. Real
 * Stripe TEST mode is the CI E2E job, which needs the owner's TEST key.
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
      // B140-08: carts outside the stores keep the margin floor too.
      bindMarginFloorFixture(container)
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

    it("checkout pays through the stripe-checkout provider and records the PaymentIntent", async () => {
      const { payment, pi, amount } = await stripePaidOrder()
      expect(payment.provider_id).toBe("pp_stripe-checkout_stripe-checkout")
      expect(payment.data!.payment_intent_id).toBe(pi)
      expect(Math.round(Number(payment.amount) * 100)).toBe(amount)
      // A wrongly signed event (secret built by concatenation, never a literal).
      const wrong = signedEvent(
        "checkout.session.completed",
        { id: "cs_test_none" },
        { secret: "whsec_" + "wrong".repeat(6) }
      )
      expect((await deliver(wrong.payload, wrong.header)).status).toBe(400)
    })

    it("a refund goes through the money lock, the real executor and the SDK to Stripe, and books the ledger once", async () => {
      const { order_id, pi, amount } = await stripePaidOrder()
      const created = await apost("/refunds", refundBody(order_id, 1_000))
      expect(created.status).toBe(201)
      expect(created.data.refund.provider_id).toBe(
        "pp_stripe-checkout_stripe-checkout"
      )
      const id = created.data.refund.id
      expect(
        (await apost("/refunds", refundBody(order_id, amount + 1))).data.code
      ).toBe("refund_exceeds_captured")

      // Held money lock: 409 order_busy and nothing reaches Stripe.
      const locking = container.resolve(Modules.LOCKING) as any
      let release!: () => void
      const held = new Promise<void>((r) => (release = r))
      let holding!: () => void
      const taken = new Promise<void>((r) => (holding = r))
      const holder = locking.execute(`ac:order-money:${order_id}`, () => {
        holding()
        return held
      })
      await taken
      const previous = process.env.ORDER_LOCK_WAIT_SECONDS
      process.env.ORDER_LOCK_WAIT_SECONDS = "1"
      try {
        const busy = await apost(`/refunds/${id}/execute`, {
          store_id: store(),
        })
        expect(busy.status).toBe(409)
        expect(busy.data.code).toBe("order_busy")
        expect(refundCalls("POST")).toHaveLength(0)
      } finally {
        release()
        await holder
        if (previous === undefined) delete process.env.ORDER_LOCK_WAIT_SECONDS
        else process.env.ORDER_LOCK_WAIT_SECONDS = previous
      }

      const ex = await apost(`/refunds/${id}/execute`, { store_id: store() })
      expect(ex.status).toBe(200)
      expect(ex.data).toMatchObject({ attempt: 1, outcome: "succeeded" })
      const posts = refundCalls("POST")
      expect(posts).toHaveLength(1)
      expect(posts[0].idempotencyKey).toBe(`ac-refund:${id}:a1`)
      const [refund] = [...stripe.refunds.values()]
      expect(refund).toMatchObject({
        amount: 1_000,
        currency: "eur",
        payment_intent: pi,
        metadata: {
          ac_refund_request_id: id,
          ac_refund_attempt: "1",
          ac_refund_key: `ac-refund:${id}:a1`,
        },
      })
      expect(ex.data.refund.provider_refund_id).toBe(refund.id)

      const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
      const { entries: all } = await ledger.listEntries({
        store_id: store(),
        order_id,
      })
      // The ledger producer (F-03) books one customer_capture_ref for the
      // paid order; the refund adds exactly one customer_refund_ref and
      // nothing else.
      const captures = all.filter((e: any) => e.kind === "customer_capture_ref")
      expect(captures).toHaveLength(1)
      expect(captures[0].amount_minor).toBeGreaterThan(0)
      const entries = all.filter((e: any) => e.kind !== "customer_capture_ref")
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({
        kind: "customer_refund_ref",
        amount_minor: -1_000,
        refund_request_id: id,
        source: REFUND_LEDGER_SOURCE,
        source_ref: `stripe_test:${refund.id}`,
        status: "confirmed",
      })
      // Execute again or reconcile: nothing is sent or booked twice.
      expect(
        (await apost(`/refunds/${id}/execute`, { store_id: store() })).data.code
      ).toBe("invalid_state")
      expect(
        (await apost(`/refunds/${id}/reconcile`, { store_id: store() })).status
      ).toBe(200)
      expect(refundCalls("POST")).toHaveLength(1)
      expect(stripe.refunds.size).toBe(1)
      expect(
        refundEntries(
          (await ledger.listEntries({ store_id: store(), order_id })).entries
        )
      ).toHaveLength(1)
    })

    it("a lost Stripe answer stays submitted and is reconciled by listing refunds, never re-sent", async () => {
      const { order_id, pi } = await stripePaidOrder()
      const id = (await apost("/refunds", refundBody(order_id, 700))).data
        .refund.id
      stripe.refundMode = { kind: "drop_after_create" }
      const ex = await apost(`/refunds/${id}/execute`, { store_id: store() })
      expect(ex.data).toMatchObject({
        outcome: "uncertain",
        refund: { status: "submitted" },
      })
      // The SDK retried with the same key; Stripe holds exactly one refund.
      const posts = refundCalls("POST")
      expect(posts.length).toBeGreaterThanOrEqual(1)
      expect(new Set(posts.map((c) => c.idempotencyKey))).toEqual(
        new Set([`ac-refund:${id}:a1`])
      )
      expect(stripe.refunds.size).toBe(1)
      expect(refundExceptions()).toEqual([["payment_uncertain", id]])

      stripe.refundMode = { kind: "ok" }
      const sent = posts.length
      const rec = await apost(`/refunds/${id}/reconcile`, { store_id: store() })
      const [refund] = [...stripe.refunds.values()]
      expect(rec.data).toMatchObject({
        outcome: "succeeded",
        refund: { status: "succeeded", provider_refund_id: refund.id },
      })
      expect(refund.payment_intent).toBe(pi)
      expect(refundCalls("GET").length).toBeGreaterThanOrEqual(1)
      expect(refundCalls("POST")).toHaveLength(sent)
      const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
      expect(
        refundEntries(
          (await ledger.listEntries({ store_id: store(), order_id })).entries
        )
      ).toHaveLength(1)
    })

    it("a definite Stripe refusal fails the refund with Stripe's code and books nothing", async () => {
      const { order_id } = await stripePaidOrder()
      const id = (await apost("/refunds", refundBody(order_id, 500))).data
        .refund.id
      stripe.refundMode = { kind: "refuse", code: "charge_disputed" }
      const ex = await apost(`/refunds/${id}/execute`, { store_id: store() })
      expect(ex.data).toMatchObject({
        outcome: "failed",
        refund: { status: "failed", outcome_code: "stripe_charge_disputed" },
      })
      expect(stripe.refunds.size).toBe(0)
      expect(refundExceptions()).toEqual([["refund_failed", id]])
      const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
      expect(
        refundEntries(
          (await ledger.listEntries({ store_id: store(), order_id })).entries
        )
      ).toHaveLength(0)
    })
  },
})
