import { asValue } from "@medusajs/framework/awilix"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { createLinkedFulfillment } from "./helpers/paid-order"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../src/lib/ops/exception-port"
import {
  GOVERNANCE_PORT_KEY,
  type Authorization,
} from "../../src/lib/ops/governance-port"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import {
  memoryOutbox,
  resetOutbox,
} from "../../src/modules/notifications/providers/email/memory-outbox"
import { REFUND_ISSUED } from "../../src/modules/notifications/templates/customer"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch/setup"
import type { StripeRefundExecutor } from "../../src/modules/stripe-checkout/refund"
import {
  ORDER_PAYMENT_FACTS_KEY,
  REFUND_EXECUTOR_KEY,
  medusaOrderPayments,
} from "../../src/workflows/post-purchase/sources"

/**
 * B119-08: returns and refunds end to end after shipping, through the real
 * routes and modules: return -> governed authorise -> RMA -> received ->
 * linked refund -> Stripe TEST boundary (scripted executor, no network) ->
 * ledger -> customer mail -> refund split (refund-split-v1 + 4.7.2
 * shipping). Payments are SIMULATED (Medusa system provider). Every
 * expected number is computed here from the scenario, never read back.
 * Order: line A 2 x 12.10, line B 1 x 24.20, standard shipping 4.95, all
 * 21 % VAT included; captured 53.35.
 */

applyTestEnv()
process.env.MAIL_TRANSPORT = "memory"
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "100000"
process.env.MEASUREMENT_ADMIN_RATE_LIMIT = "100000"
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
jest.setTimeout(240 * 1000)

const PP = "/admin/ac/post-purchase"
const STORE = "sc_rre_store_a"
const A_UNIT = 1210
const B_UNIT = 2420
const SHIP = 495
const CAPTURED = 2 * A_UNIT + B_UNIT + SHIP // 5335
/** refund-split-v1 without VAT, 21 %, half up. */
const net = (gross: number) => Math.floor((gross * 100 * 2 + 121) / (121 * 2))

const executor: StripeRefundExecutor = {
  async create(req) {
    return {
      kind: "refund",
      refund: {
        id: `re_${req.refund_request_id.slice(-8)}_${req.attempt}`,
        status: "succeeded",
        amount_minor: req.amount_minor,
        currency: req.currency,
      },
    }
  },
  async lookup() {
    return { kind: "absent" }
  },
} as StripeRefundExecutor

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let keyN = 0
    const ok = { validateStatus: () => true }
    const key = () => `rre-key-${Date.now()}-${++keyN}`
    const post = (p: string, b: unknown) => api.post(p, b, { ...ok, ...admin })
    const pp = (p: string, b: unknown) => post(`${PP}${p}`, b)
    const settle = async (n = 14) => {
      for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 150))
    }
    const ledger = () => container.resolve(FINANCE_LEDGER_MODULE) as any
    const eur = (minor: number) =>
      `${Math.floor(minor / 100)},${String(minor % 100).padStart(2, "0")}`

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "returns-e2e@example.test" })
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: user.id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: user.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
      await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ id: STORE, name: "Returns e2e" }] as never)
      await (container.resolve(STORE_LAUNCH_MODULE) as any).insertStoreProfile({
        sales_channel_id: STORE,
        publishable_key_id: "apk_rre",
        price_list_id: "pl_rre",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://shop-rre.example.test",
      })
      const realGovernance = container.resolve(GOVERNANCE_PORT_KEY) as any
      const allowAll = Object.create(realGovernance)
      allowAll.authorize = async (): Promise<Authorization> => ({
        decision: "allow",
        policy_version: "fake-v1",
        reservation_id: "res_1",
      })
      allowAll.confirm = async () => undefined
      container.register(GOVERNANCE_PORT_KEY, asValue(allowAll))
      container.register(
        EXCEPTION_PORT_KEY,
        asValue(new RecordingExceptionPort())
      )
      container.register(REFUND_EXECUTOR_KEY, asValue(executor))
      const medusa = medusaOrderPayments(container, {
        providers: ["pp_system_default"],
      })
      container.register(
        ORDER_PAYMENT_FACTS_KEY,
        asValue({
          read: async (id: string) => {
            const f = await medusa.read(id)
            if (!f) return f
            return {
              ...f,
              payments: f.payments.map((p) => ({
                ...p,
                provider_payment_ref:
                  p.provider_payment_ref ?? `pi_sim_${p.payment_id.slice(-10)}`,
              })),
            }
          },
        })
      )
    })
    beforeEach(() => resetOutbox())

    const vat = [
      { code: "vat", rate: 21, description: "VAT", provider_id: "system" },
    ]

    /** The scenario order, paid in full and shipped (a fulfilment is linked). */
    async function shippedOrder(email: string) {
      const order: { id: string } = await (
        container.resolve(Modules.ORDER) as any
      ).createOrders({
        currency_code: "eur",
        sales_channel_id: STORE,
        email,
        shipping_address: { country_code: "nl" },
        billing_address: { country_code: "nl" },
        items: [
          {
            title: "Mug A",
            quantity: 2,
            unit_price: A_UNIT / 100,
            is_tax_inclusive: true,
            tax_lines: vat,
          },
          {
            title: "Lamp B",
            quantity: 1,
            unit_price: B_UNIT / 100,
            is_tax_inclusive: true,
            tax_lines: vat,
          },
        ],
        shipping_methods: [
          {
            name: "Standard",
            amount: SHIP / 100,
            is_tax_inclusive: true,
            tax_lines: vat,
          },
        ],
      } as never)
      const payments = container.resolve(Modules.PAYMENT)
      const [pc] = await payments.createPaymentCollections([
        { currency_code: "eur", amount: CAPTURED / 100 },
      ])
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: order.id },
        [Modules.PAYMENT]: { payment_collection_id: pc.id },
      })
      const session = await payments.createPaymentSession(pc.id, {
        provider_id: "pp_system_default",
        amount: CAPTURED / 100,
        currency_code: "eur",
        data: {},
      })
      const payment = (await payments.authorizePaymentSession(session.id, {}))!
      await payments.capturePayment({
        payment_id: payment.id,
        amount: CAPTURED / 100,
      })
      await createLinkedFulfillment(container, order.id)
      const { data } = await (
        container.resolve(ContainerRegistrationKeys.QUERY) as any
      ).graph({
        entity: "order",
        fields: [
          "id",
          "total",
          "shipping_total",
          "items.id",
          "items.title",
          "items.total",
          "shipping_methods.id",
        ],
        filters: { id: order.id },
      })
      const o = data[0]
      const line = (t: string) => o.items.find((i: any) => i.title === t).id
      // The scenario as Medusa computed it (guards the fixture itself).
      expect(Math.round(Number(o.total) * 100)).toBe(CAPTURED)
      expect(Math.round(Number(o.shipping_total) * 100)).toBe(SHIP)
      return {
        order_id: order.id as string,
        a: line("Mug A") as string,
        b: line("Lamp B") as string,
        method: o.shipping_methods[0].id as string,
      }
    }

    /** A return through authorise, RMA and receipt; returns its id. */
    async function receivedReturn(
      order_id: string,
      lines: { order_line_id: string; quantity: number }[]
    ) {
      const created = await pp("/returns", {
        store_id: STORE,
        order_id,
        lines,
        reason_code: "changed_mind",
        idempotency_key: key(),
      })
      expect(created.status).toBe(201)
      const id = created.data.return_request.id as string
      const auth = await pp(`/returns/${id}/decide`, {
        store_id: STORE,
        decision: "authorise",
        reason_code: "checked",
      })
      expect(auth.data.return_request?.status).toBe("authorised")
      const tr = (to: string, extra: Record<string, unknown> = {}) =>
        pp(`/returns/${id}/transition`, {
          store_id: STORE,
          to,
          reason_code: "update",
          ...extra,
        })
      expect(
        (await tr("in_transit", { supplier_return_ref: `RMA-${keyN}` })).data
          .return_request.status
      ).toBe("in_transit")
      expect(
        (await tr("received", { evidence_ref: "scan:1" })).data.return_request
          .status
      ).toBe("received")
      return id
    }

    async function refundReturn(
      order_id: string,
      return_request_id: string,
      amount_minor: number
    ) {
      return pp("/refunds", {
        store_id: STORE,
        order_id,
        amount_minor,
        currency: "eur",
        reason_code: "customer_return",
        return_request_id,
        idempotency_key: key(),
      })
    }

    async function execute(id: string) {
      const ex = await pp(`/refunds/${id}/execute`, { store_id: STORE })
      expect(ex.data.refund.status).toBe("succeeded")
    }

    const ledgerRefunds = async (order_id: string) =>
      (
        (await ledger().listEntries({ store_id: STORE, order_id })).entries as {
          kind: string
          amount_minor: number | string
        }[]
      )
        .filter((e) => e.kind === "customer_refund_ref")
        .map((e) => Number(e.amount_minor))

    it("partial return after shipping: the refund is capped at the returned unit, no shipping; ledger, mail and split agree; the unit cannot be returned twice", async () => {
      const o = await shippedOrder("partial@example.test")
      const r1 = await receivedReturn(o.order_id, [
        { order_line_id: o.a, quantity: 1 },
      ])
      // One unit of A more than the return is worth: refused with the cap.
      const over = await refundReturn(o.order_id, r1, A_UNIT + 1)
      expect([over.status, over.data]).toEqual([
        409,
        expect.objectContaining({
          code: "refund_exceeds_return",
          lines_minor: A_UNIT,
          shipping_minor: 0,
          max_minor: A_UNIT,
        }),
      ])
      const refund = await refundReturn(o.order_id, r1, A_UNIT)
      expect(refund.status).toBe(201)
      await execute(refund.data.refund.id)
      // Ledger: one customer refund reference of exactly the refund.
      expect(await ledgerRefunds(o.order_id)).toEqual([-A_UNIT])
      // Mail: one refund mail with the same amount.
      await settle()
      const mails = memoryOutbox.filter(
        (m) => m.template === REFUND_ISSUED && m.to === "partial@example.test"
      )
      expect(mails).toHaveLength(1)
      expect(mails[0].text).toContain(eur(A_UNIT))
      // The returned unit cannot be returned again; the other unit can.
      const again = await pp("/returns", {
        store_id: STORE,
        order_id: o.order_id,
        lines: [{ order_line_id: o.a, quantity: 2 }],
        reason_code: "changed_mind",
        idempotency_key: key(),
      })
      expect([again.status, again.data]).toEqual([
        409,
        expect.objectContaining({
          code: "quantity_exceeds_returnable",
          order_line_id: o.a,
          returnable: 1,
        }),
      ])
      // Refund split of the same gross: entries without VAT add up exactly.
      const split = await post("/admin/ac/measurement/order-refunds", {
        store_id: STORE,
        order_id: o.order_id,
        gross_refund_minor: String(A_UNIT),
        expected_previous_gross_minor: "0",
        idempotency_key: `rre-split-${o.order_id}`,
        source_note_code: "stripe_dashboard",
      })
      expect(split.status).toBe(201)
      const entries = split.data.lines as {
        gross_minor: string
        excl_vat_minor: string
      }[]
      expect(entries.reduce((s, e) => s + Number(e.gross_minor), 0)).toBe(
        A_UNIT
      )
      expect(entries.reduce((s, e) => s + Number(e.excl_vat_minor), 0)).toBe(
        net(A_UNIT)
      )
    })

    it("full withdrawal in two returns: the completing return adds the standard shipping once; refunds, ledger and split equal the captured money", async () => {
      const o = await shippedOrder("withdrawal@example.test")
      const r1 = await receivedReturn(o.order_id, [
        { order_line_id: o.a, quantity: 2 },
      ])
      const over1 = await refundReturn(o.order_id, r1, 2 * A_UNIT + SHIP)
      expect(over1.data).toMatchObject({
        code: "refund_exceeds_return",
        max_minor: 2 * A_UNIT,
        shipping_minor: 0,
      })
      const f1 = await refundReturn(o.order_id, r1, 2 * A_UNIT)
      expect(f1.status).toBe(201)
      await execute(f1.data.refund.id)
      const r2 = await receivedReturn(o.order_id, [
        { order_line_id: o.b, quantity: 1 },
      ])
      const over2 = await refundReturn(o.order_id, r2, B_UNIT + SHIP + 1)
      expect(over2.data).toMatchObject({
        code: "refund_exceeds_return",
        lines_minor: B_UNIT,
        shipping_minor: SHIP,
        max_minor: B_UNIT + SHIP,
      })
      const f2 = await refundReturn(o.order_id, r2, B_UNIT + SHIP)
      expect(f2.status).toBe(201)
      await execute(f2.data.refund.id)
      // Everything the customer paid went back, exactly once.
      const refs = await ledgerRefunds(o.order_id)
      expect(refs.sort((x, y) => x - y)).toEqual(
        [-(B_UNIT + SHIP), -2 * A_UNIT].sort((x, y) => x - y)
      )
      expect(refs.reduce((s, n) => s + n, 0)).toBe(-CAPTURED)
      // Nothing is left to refund.
      const more = await pp("/refunds", {
        store_id: STORE,
        order_id: o.order_id,
        amount_minor: 1,
        currency: "eur",
        reason_code: "goodwill",
        idempotency_key: key(),
      })
      expect([more.status, more.data.code]).toEqual([
        409,
        "refund_exceeds_captured",
      ])
      await settle()
      const mails = memoryOutbox
        .filter(
          (m) =>
            m.template === REFUND_ISSUED && m.to === "withdrawal@example.test"
        )
        .map((m) => m.text)
      expect(mails).toHaveLength(2)
      expect(mails.some((t) => t.includes(eur(2 * A_UNIT)))).toBe(true)
      expect(mails.some((t) => t.includes(eur(B_UNIT + SHIP)))).toBe(true)
      // Split: the lines' gross plus the shipping refund per method.
      const split = await post("/admin/ac/measurement/order-refunds", {
        store_id: STORE,
        order_id: o.order_id,
        gross_refund_minor: String(2 * A_UNIT + B_UNIT),
        expected_previous_gross_minor: "0",
        shipping_refund_minor: String(SHIP),
        expected_previous_shipping_minor: "0",
        idempotency_key: `rre-split-${o.order_id}`,
        source_note_code: "stripe_dashboard",
      })
      expect(split.status).toBe(201)
      const lines = split.data.lines as {
        gross_minor: string
        excl_vat_minor: string
      }[]
      const ship = split.data.shipping as {
        line_id: string
        gross_minor: string
        excl_vat_minor: string
      }[]
      // Fully refunded lines: the gross equals the paid totals and the
      // amounts without VAT add up to the per-rate credit amount.
      expect(lines.reduce((s, e) => s + Number(e.gross_minor), 0)).toBe(
        2 * A_UNIT + B_UNIT
      )
      expect(lines.reduce((s, e) => s + Number(e.excl_vat_minor), 0)).toBe(
        net(2 * A_UNIT + B_UNIT)
      )
      expect(ship).toEqual([
        expect.objectContaining({
          line_id: o.method,
          gross_minor: String(SHIP),
          excl_vat_minor: String(net(SHIP)),
        }),
      ])
      // Refunds (Stripe side), ledger and the split's gross agree.
      expect(
        lines.reduce((s, e) => s + Number(e.gross_minor), 0) +
          Number(ship[0].gross_minor)
      ).toBe(-refs.reduce((s, n) => s + n, 0))
    })

    it("parallel returns of the same unit: exactly one is accepted", async () => {
      const o = await shippedOrder("parallel@example.test")
      const answers = await Promise.all(
        Array.from({ length: 6 }, () =>
          pp("/returns", {
            store_id: STORE,
            order_id: o.order_id,
            lines: [{ order_line_id: o.b, quantity: 1 }],
            reason_code: "changed_mind",
            idempotency_key: key(),
          })
        )
      )
      const codes = answers.map((a) =>
        a.status === 201 ? 201 : `${a.status}:${a.data.code}`
      )
      expect(codes.filter((c) => c === 201)).toHaveLength(1)
      expect(codes.filter((c) => c !== 201)).toEqual(
        Array(5).fill("409:quantity_exceeds_returnable")
      )
    })

    it("a full withdrawal in one return may refund lines plus shipping, not more", async () => {
      const o = await shippedOrder("one-go@example.test")
      const r = await receivedReturn(o.order_id, [
        { order_line_id: o.a, quantity: 2 },
        { order_line_id: o.b, quantity: 1 },
      ])
      const over = await refundReturn(o.order_id, r, CAPTURED + 1)
      // The return cap and the captured cap are the same here; the return
      // check runs first.
      expect([over.status, over.data.code, over.data.max_minor]).toEqual([
        409,
        "refund_exceeds_return",
        CAPTURED,
      ])
      const full = await refundReturn(o.order_id, r, CAPTURED)
      expect(full.status).toBe(201)
      await execute(full.data.refund.id)
      expect(await ledgerRefunds(o.order_id)).toEqual([-CAPTURED])
    })
  },
})
