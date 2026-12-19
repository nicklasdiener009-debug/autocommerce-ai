import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import Stripe from "stripe"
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
 * B160-02: one order's whole money lifecycle over HTTP, against a real
 * database, asserting that the finance ledger and reconciliation agree with
 * the scenario at every step and at the end.
 *
 *   paid (Stripe Checkout via the FIXTURE server, signed webhook)
 *   -> partial refund (damaged)
 *   -> goodwill shipping refund (cap = shipping paid, refund-split 4.7.2)
 *   -> cancelled line (the supplier could not deliver it): full line refund
 *   -> return of one unit: authorise, RMA, received, linked refund, close
 *   -> dispute created, then closed won (B157-02 webhook)
 *
 * Refunds run through the post-purchase routes with the REAL Stripe refund
 * executor against the fixture, the money lock and the real ledger.
 * Governance and exceptions are fake ports (their own specs cover them).
 * Every expected number is computed here from the order's own totals, never
 * read back from the ledger under test.
 *
 * FIXTURE: proves our code against Stripe's wire format, not Stripe.
 * The supplier side of a supplier cancellation (supplier_cost /
 * supplier_refund rows) is covered in supplier-orders.spec; here the
 * customer-money side of the cancelled line is checked.
 */

applyTestEnv()
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "10000"
process.env.FINANCE_ADMIN_RATE_LIMIT = "10000"
process.env.MEASUREMENT_ADMIN_RATE_LIMIT = "10000"
jest.setTimeout(300 * 1000)

const PP = "/admin/ac/post-purchase"
const MUG = "DEMO-MUG-STD"
const TOTE = "DEMO-TOTE-STD"

const stripe = new StripeFixtureServer()
beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

class AllowGovernance implements GovernancePort {
  async authorize(_req: AuthorizeRequest): Promise<Authorization> {
    return {
      decision: "allow",
      policy_version: "fake-v1",
      reservation_id: "r1",
    }
  }
  async confirm() {}
  async isPaused() {
    return false
  }
}

const minor = (v: unknown) => Math.round(Number(v) * 100)
const CUSTOMER_KINDS = [
  "customer_capture_ref",
  "customer_refund_ref",
  "chargeback",
  "chargeback_reversal",
]

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let seed: SeedResult
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let keyN = 0
    const ok = { validateStatus: () => true }
    const shop = () => ({
      headers: { "x-publishable-api-key": seed.publishable_key },
    })
    const spost = (p: string, b: unknown = {}) =>
      api.post(p, b, { ...ok, ...shop() })
    const sget = (p: string) => api.get(p, { ...ok, ...shop() })
    const apost = (p: string, b: unknown) => api.post(p, b, { ...ok, ...admin })
    const store = () => seed.sales_channel_id
    const key = () => `b160-02-${Date.now()}-${++keyN}`

    const deliverRaw = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
    const deliverDispute = (type: string, dispute: Record<string, unknown>) => {
      const payload = JSON.stringify({
        id: `evt_test_b160_${Date.now()}_${++keyN}`,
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
      return deliverRaw(payload, header)
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
    })

    beforeEach(async () => {
      container = getContainer()
      stripe.reset()
      container.register(GOVERNANCE_PORT_KEY, asValue(new AllowGovernance()))
      container.register(
        EXCEPTION_PORT_KEY,
        asValue(new RecordingExceptionPort())
      )
      const users = container.resolve(Modules.USER)
      const [user] = await users.listUsers({ email: "b160-02@example.test" })
      const u =
        user ?? (await users.createUsers({ email: "b160-02@example.test" }))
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

    /** Cart (2 mugs + 1 tote + shipping) -> Checkout Session -> signed webhook -> order. */
    async function paidOrder() {
      const cart = await spost("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(cart.status).toBe(200)
      const cartId = cart.data.cart.id as string
      for (const [sku, quantity] of [
        [MUG, 2],
        [TOTE, 1],
      ] as const) {
        const r = await spost(`/store/carts/${cartId}/line-items`, {
          variant_id: await variantId(sku),
          quantity,
        })
        expect(r.status).toBe(200)
      }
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
      expect((await spost(`/store/ac/checkout/${cartId}/start`)).status).toBe(
        200
      )
      const csId = [...stripe.sessions.keys()][0]
      const session = stripe.markPaid(csId)
      const { payload, header } = signedEvent(
        "checkout.session.completed",
        session
      )
      expect((await deliverRaw(payload, header)).status).toBe(200)
      const [link] = await waitFor(async () => {
        const l = await ordersForCart(container, cartId)
        return l.length ? l : null
      })
      const order_id = link.order_id as string
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const order = await waitFor(async () => {
        const { data } = await query.graph({
          entity: "order",
          fields: [
            "id",
            "total",
            "shipping_total",
            "items.id",
            "items.quantity",
            "items.total",
            "items.variant_sku",
            "payment_collections.payments.captured_at",
            "payment_collections.payments.amount",
          ],
          filters: { id: order_id },
        })
        const o = data[0] as any
        return o?.payment_collections?.[0]?.payments?.[0]?.captured_at
          ? o
          : null
      })
      const line = (sku: string) =>
        order.items.find((i: any) => i.variant_sku === sku)
      return {
        order_id,
        pi: session.payment_intent as string,
        captured: session.amount_total as number,
        total: minor(order.total),
        shipping: minor(order.shipping_total),
        mug: {
          id: line(MUG).id as string,
          qty: Number(line(MUG).quantity),
          total: minor(line(MUG).total),
        },
        tote: { id: line(TOTE).id as string, total: minor(line(TOTE).total) },
      }
    }

    /** Request + execute one refund; returns the executed refund. */
    async function refund(
      order_id: string,
      amount_minor: number,
      reason_code: string,
      extra: Record<string, unknown> = {}
    ) {
      const created = await apost(`${PP}/refunds`, {
        store_id: store(),
        order_id,
        amount_minor,
        currency: "eur",
        reason_code,
        idempotency_key: key(),
        ...extra,
      })
      expect([created.status, created.data.code]).toEqual([201, undefined])
      const ex = await apost(
        `${PP}/refunds/${created.data.refund.id}/execute`,
        {
          store_id: store(),
        }
      )
      expect(ex.status).toBe(200)
      expect(ex.data.outcome).toBe("succeeded")
      return ex.data.refund
    }

    const ledgerRows = async (order_id: string) =>
      (
        await (container.resolve(FINANCE_LEDGER_MODULE) as any).listEntries({
          store_id: store(),
          order_id,
          limit: 500,
        })
      ).entries as any[]
    /** Confirmed customer-money rows of the order, summed (minor units). */
    const customerNet = async (order_id: string) => {
      const rows = (await ledgerRows(order_id)).filter(
        (e) => CUSTOMER_KINDS.includes(e.kind) && e.status === "confirmed"
      )
      return rows.reduce((a, e) => a + Number(e.amount_minor), 0)
    }
    const recon = async (order_id: string) => {
      const day = 24 * 3600 * 1000
      const r = await apost("/admin/ac/finance/reconciliations", {
        store_id: store(),
        from: new Date(Date.now() - day).toISOString(),
        to: new Date(Date.now() + day).toISOString(),
        order_ids: [order_id],
      })
      expect(r.status).toBe(201)
      return (r.data.discrepancies as any[]).filter(
        (d) => d.order_id === order_id
      )
    }

    it("paid -> partial refund -> goodwill shipping -> cancelled line -> return -> dispute: ledger and recon agree at every step", async () => {
      const o = await paidOrder()
      // The scenario's own numbers: what Stripe collected is the order total.
      expect(o.captured).toBe(o.total)
      expect(o.mug.qty).toBe(2)
      expect(o.shipping).toBeGreaterThan(0)
      expect(o.mug.total + o.tote.total + o.shipping).toBe(o.total)

      // 1. paid: one capture reference of the captured amount.
      await waitFor(async () => ((await customerNet(o.order_id)) ? true : null))
      expect(await customerNet(o.order_id)).toBe(o.captured)
      expect(await recon(o.order_id)).toEqual([])

      let refunded = 0
      const ids: string[] = []

      // 2. partial refund (damaged)
      const partial = 1_000
      ids.push((await refund(o.order_id, partial, "damaged")).id)
      refunded += partial
      expect(await customerNet(o.order_id)).toBe(o.captured - refunded)
      expect(await recon(o.order_id)).toEqual([])

      // 3. goodwill shipping refund, at most the shipping paid.
      ids.push((await refund(o.order_id, o.shipping, "goodwill")).id)
      refunded += o.shipping
      expect(await customerNet(o.order_id)).toBe(o.captured - refunded)

      // 4. the tote cannot be delivered (supplier cancelled): full line refund.
      ids.push((await refund(o.order_id, o.tote.total, "order_cancelled")).id)
      refunded += o.tote.total
      expect(await customerNet(o.order_id)).toBe(o.captured - refunded)
      expect(await recon(o.order_id)).toEqual([])

      // 5. return of one mug: authorise, RMA, received, linked refund, close.
      const created = await apost(`${PP}/returns`, {
        store_id: store(),
        order_id: o.order_id,
        lines: [{ order_line_id: o.mug.id, quantity: 1 }],
        reason_code: "damaged",
        idempotency_key: key(),
      })
      expect(created.status).toBe(201)
      const rid = created.data.return_request.id as string
      expect(
        (
          await apost(`${PP}/returns/${rid}/decide`, {
            store_id: store(),
            decision: "authorise",
            reason_code: "checked",
          })
        ).data.return_request.status
      ).toBe("authorised")
      const tr = (to: string, extra: Record<string, unknown> = {}) =>
        apost(`${PP}/returns/${rid}/transition`, {
          store_id: store(),
          to,
          reason_code: "update",
          ...extra,
        })
      expect(
        (await tr("in_transit", { supplier_return_ref: "RMA-B160" })).data
          .return_request.status
      ).toBe("in_transit")
      expect(
        (await tr("received", { evidence_ref: "scan:b160" })).data
          .return_request.status
      ).toBe("received")
      // One unit's paid share of the mug line (half up), not the partial
      // refund already given: the customer is owed the unit they sent back.
      const unit = Math.round(o.mug.total / o.mug.qty)
      const unitRefund = Math.min(unit, o.captured - refunded)
      const rr = await refund(o.order_id, unitRefund, "customer_return", {
        return_request_id: rid,
      })
      ids.push(rr.id)
      refunded += unitRefund
      expect((await tr("closed")).data.return_request).toMatchObject({
        status: "closed",
        refund_request_id: rr.id,
      })
      expect(await customerNet(o.order_id)).toBe(o.captured - refunded)

      // Nothing beyond what is left: refused, nothing sent, nothing booked.
      const over = await apost(`${PP}/refunds`, {
        store_id: store(),
        order_id: o.order_id,
        amount_minor: o.captured - refunded + 1,
        currency: "eur",
        reason_code: "other",
        idempotency_key: key(),
      })
      expect(over.data.code).toBe("refund_exceeds_captured")

      // Every executed refund reached Stripe exactly once, with our amounts.
      const posts = stripe.calls.filter(
        (c) => c.path === "/v1/refunds" && c.method === "POST"
      )
      expect(posts).toHaveLength(ids.length)
      const sentTotal = [...stripe.refunds.values()].reduce(
        (a: number, r: any) => a + Number(r.amount),
        0
      )
      expect(sentTotal).toBe(refunded)
      // One customer_refund_ref per refund, no doubles from Medusa events.
      const refundRows = (await ledgerRows(o.order_id)).filter(
        (e) => e.kind === "customer_refund_ref"
      )
      expect(refundRows).toHaveLength(ids.length)
      expect(refundRows.reduce((a, e) => a + Number(e.amount_minor), 0)).toBe(
        -refunded
      )
      expect(await recon(o.order_id)).toEqual([])

      // 6. dispute on what the customer still paid: created, then won.
      const disputed = o.captured - refunded
      const d = {
        id: `dp_test_b160_${Date.now()}`,
        object: "dispute",
        amount: disputed,
        currency: "eur",
        charge: "ch_test_b160",
        payment_intent: o.pi,
        status: "needs_response",
        reason: "fraudulent",
        livemode: false,
        created: Math.floor(Date.now() / 1000),
      }
      expect((await deliverDispute("charge.dispute.created", d)).status).toBe(
        200
      )
      expect(await customerNet(o.order_id)).toBe(
        o.captured - refunded - disputed
      )
      expect(
        (await deliverDispute("charge.dispute.closed", { ...d, status: "won" }))
          .status
      ).toBe(200)
      const cb = (await ledgerRows(o.order_id))
        .filter(
          (e) => e.kind === "chargeback" || e.kind === "chargeback_reversal"
        )
        .map((e) => [e.kind, Number(e.amount_minor)])
        .sort()
      expect(cb).toEqual([
        ["chargeback", -disputed],
        ["chargeback_reversal", disputed],
      ])

      // End state: ledger = captured - refunds, zero drift; recon clean.
      expect(await customerNet(o.order_id)).toBe(o.captured - refunded)
      expect(await recon(o.order_id)).toEqual([])

      // Measurement split: lines and shipping restated once, shipping capped.
      const lineRefund = partial + o.tote.total + unitRefund
      const tooMuch = await apost("/admin/ac/measurement/order-refunds", {
        store_id: store(),
        order_id: o.order_id,
        gross_refund_minor: String(lineRefund),
        expected_previous_gross_minor: "0",
        shipping_refund_minor: String(o.shipping + 1),
        expected_previous_shipping_minor: "0",
        idempotency_key: key(),
        source_note_code: "stripe_dashboard",
      })
      expect([tooMuch.status, tooMuch.data.code]).toEqual([
        400,
        "refund_exceeds_shipping",
      ])
      const split = await apost("/admin/ac/measurement/order-refunds", {
        store_id: store(),
        order_id: o.order_id,
        gross_refund_minor: String(lineRefund),
        expected_previous_gross_minor: "0",
        shipping_refund_minor: String(o.shipping),
        expected_previous_shipping_minor: "0",
        idempotency_key: key(),
        source_note_code: "stripe_dashboard",
      })
      expect(split.status).toBe(201)
      const sum = (xs: any[], f: string) =>
        xs.reduce((a, x) => a + Number(x[f]), 0)
      expect(sum(split.data.lines, "gross_minor")).toBe(lineRefund)
      expect(sum(split.data.shipping, "gross_minor")).toBe(o.shipping)
      // Split gross (lines + shipping) = refunds executed = ledger refunds.
      expect(lineRefund + o.shipping).toBe(refunded)
    })

    it("FINDING check (B119-08 D1): a refund linked to a one-unit return is capped at that unit's paid value", async () => {
      const o = await paidOrder()
      const created = await apost(`${PP}/returns`, {
        store_id: store(),
        order_id: o.order_id,
        lines: [{ order_line_id: o.mug.id, quantity: 1 }],
        reason_code: "damaged",
        idempotency_key: key(),
      })
      expect(created.status).toBe(201)
      const rid = created.data.return_request.id as string
      await apost(`${PP}/returns/${rid}/decide`, {
        store_id: store(),
        decision: "authorise",
        reason_code: "checked",
      })
      await apost(`${PP}/returns/${rid}/transition`, {
        store_id: store(),
        to: "in_transit",
        reason_code: "update",
        supplier_return_ref: "RMA-B160-CAP",
      })
      await apost(`${PP}/returns/${rid}/transition`, {
        store_id: store(),
        to: "received",
        reason_code: "update",
        evidence_ref: "scan:b160-cap",
      })
      const unit = Math.round(o.mug.total / o.mug.qty)
      // The whole order for a one-unit return must be refused.
      const r = await apost(`${PP}/refunds`, {
        store_id: store(),
        order_id: o.order_id,
        amount_minor: o.captured,
        currency: "eur",
        reason_code: "customer_return",
        return_request_id: rid,
        idempotency_key: key(),
      })
      expect({ status: r.status, code: r.data.code, unit }).toEqual({
        status: 409,
        code: "refund_exceeds_return",
        unit,
      })
    })
  },
})
