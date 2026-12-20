import { asValue } from "@medusajs/framework/awilix"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { SUPPLIER_ORDER_MODULE } from "../../src/modules/supplier-order"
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
 * B183-02: return journey variants (refused item, supplier cancel, goodwill at cap, replay); same fixture as returns-refund-e2e.spec.ts. Base: B119-08 returns and refunds end to end after shipping, through the real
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
const STORE = "sc_rrv_store_a"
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
    const key = () => `rrv-key-${Date.now()}-${++keyN}`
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
        .createUsers({ email: "returns-variants@example.test" })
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
        .createSalesChannels([{ id: STORE, name: "Returns variants" }] as never)
      await (container.resolve(STORE_LAUNCH_MODULE) as any).insertStoreProfile({
        sales_channel_id: STORE,
        publishable_key_id: "apk_rrv",
        price_list_id: "pl_rrv",
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://shop-rrv.example.test",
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

    const transition = (id: string, to: string, extra = {}) =>
      pp(`/returns/${id}/transition`, {
        store_id: STORE,
        to,
        reason_code: "update",
        ...extra,
      })
    const requestReturn = (
      order_id: string,
      lines: { order_line_id: string; quantity: number }[]
    ) =>
      pp("/returns", {
        store_id: STORE,
        order_id,
        lines,
        reason_code: "changed_mind",
        idempotency_key: key(),
      })
    const goodwill = (order_id: string, amount_minor: number) =>
      pp("/refunds", {
        store_id: STORE,
        order_id,
        amount_minor,
        currency: "eur",
        reason_code: "goodwill",
        idempotency_key: key(),
      })

    it("refused item: a rejected or cancelled return frees the unit and never gets a refund", async () => {
      const o = await shippedOrder("refused@example.test")
      // Rejected at the decision.
      const r1 = await requestReturn(o.order_id, [
        { order_line_id: o.b, quantity: 1 },
      ])
      expect(r1.status).toBe(201)
      const id1 = r1.data.return_request.id as string
      const rej = await pp(`/returns/${id1}/decide`, {
        store_id: STORE,
        decision: "reject",
        reason_code: "outside_window",
      })
      expect(rej.data.return_request?.status).toBe("rejected")
      // A refund of a return that is not received is refused.
      const early = await refundReturn(o.order_id, id1, B_UNIT)
      expect([early.status, early.data.code]).toEqual([409, "invalid_state"])
      // The unit is returnable again: a new return is accepted, authorised,
      // then cancelled before the parcel is sent.
      const r2 = await requestReturn(o.order_id, [
        { order_line_id: o.b, quantity: 1 },
      ])
      expect(r2.status).toBe(201)
      const id2 = r2.data.return_request.id as string
      await pp(`/returns/${id2}/decide`, {
        store_id: STORE,
        decision: "authorise",
        reason_code: "checked",
      })
      expect(
        (await transition(id2, "cancelled")).data.return_request.status
      ).toBe("cancelled")
      const r3 = await requestReturn(o.order_id, [
        { order_line_id: o.b, quantity: 1 },
      ])
      expect(r3.status).toBe(201)
      // No money moved for any of them.
      expect(await ledgerRefunds(o.order_id)).toEqual([])
    })

    it("return after a supplier cancellation: the cancelled units count as refunded, so the last return earns the shipping once", async () => {
      const o = await shippedOrder("after-cancel@example.test")
      // The supplier cancelled both units of line A.
      const real = container.resolve(SUPPLIER_ORDER_MODULE)
      container.register(
        SUPPLIER_ORDER_MODULE,
        asValue({
          listScoped: async () => ({
            supplier_orders: [{ id: "so_rrv_1", status: "cancelled" }],
          }),
          listOrderLineStatuses: async () => [
            { order_line_id: o.a, quantity: 2, status: "cancelled" },
          ],
          getSupplierOrder: async () => ({
            status: "cancelled",
            items: [{ order_line_id: o.a, quantity: 2 }],
          }),
        })
      )
      try {
        const r = await receivedReturn(o.order_id, [
          { order_line_id: o.b, quantity: 1 },
        ])
        // Without the order_cancelled refund the cancelled units are not
        // counted: the return of B alone is worth B, no shipping.
        const before = await refundReturn(o.order_id, r, B_UNIT + SHIP)
        expect([
          before.status,
          before.data.code,
          before.data.max_minor,
        ]).toEqual([409, "refund_exceeds_return", B_UNIT])
        // Refund the cancellation first.
        const cancelRefund = await pp("/refunds", {
          store_id: STORE,
          order_id: o.order_id,
          amount_minor: 2 * A_UNIT,
          currency: "eur",
          reason_code: "order_cancelled",
          idempotency_key: key(),
        })
        expect(cancelRefund.status).toBe(201)
        await execute(cancelRefund.data.refund.id)
        // Now line A counts as back and refunded: the return of B completes
        // the withdrawal and earns the shipping, and not a cent more.
        const over = await refundReturn(o.order_id, r, B_UNIT + SHIP + 1)
        expect([over.status, over.data.code, over.data.max_minor]).toEqual([
          409,
          "refund_exceeds_return",
          B_UNIT + SHIP,
        ])
        const last = await refundReturn(o.order_id, r, B_UNIT + SHIP)
        expect(last.status).toBe(201)
        await execute(last.data.refund.id)
        const refs = await ledgerRefunds(o.order_id)
        expect(refs.reduce((s, n) => s + n, 0)).toBe(-CAPTURED)
        expect(refs).toHaveLength(2)
      } finally {
        container.register(SUPPLIER_ORDER_MODULE, asValue(real))
      }
    })

    it("goodwill refund at the cap: it takes exactly the remaining captured money, one cent more is refused, and a return refund is then refused", async () => {
      const o = await shippedOrder("goodwill@example.test")
      const r = await receivedReturn(o.order_id, [
        { order_line_id: o.a, quantity: 1 },
      ])
      const first = await goodwill(o.order_id, CAPTURED - A_UNIT)
      expect(first.status).toBe(201)
      await execute(first.data.refund.id)
      const over = await goodwill(o.order_id, A_UNIT + 1)
      expect([over.status, over.data.code, over.data.capacity_minor]).toEqual([
        409,
        "refund_exceeds_captured",
        A_UNIT,
      ])
      const atCap = await goodwill(o.order_id, A_UNIT)
      expect(atCap.status).toBe(201)
      await execute(atCap.data.refund.id)
      // Everything is refunded: nothing is left for the received return.
      const late = await refundReturn(o.order_id, r, 1)
      expect([late.status, late.data.code]).toEqual([
        409,
        "refund_exceeds_captured",
      ])
      const refs = await ledgerRefunds(o.order_id)
      expect(refs.reduce((s, n) => s + n, 0)).toBe(-CAPTURED)
    })

    it("closing a received return: one capped refund, a replay returns the same refund, a second refund is refused, close only after it settled", async () => {
      const o = await shippedOrder("close@example.test")
      const r = await receivedReturn(o.order_id, [
        { order_line_id: o.a, quantity: 1 },
      ])
      const k = key()
      const body = {
        store_id: STORE,
        order_id: o.order_id,
        amount_minor: A_UNIT,
        currency: "eur",
        reason_code: "customer_return",
        return_request_id: r,
        idempotency_key: k,
      }
      const f1 = await pp("/refunds", body)
      const f2 = await pp("/refunds", body)
      expect(f1.status).toBe(201)
      expect(f2.data.refund.id).toBe(f1.data.refund.id)
      // A different key for the same return is refused.
      const dup = await refundReturn(o.order_id, r, A_UNIT)
      expect([dup.status, dup.data.code]).toEqual([409, "invalid_state"])
      // Close is refused while the refund is not settled.
      const early = await transition(r, "closed")
      expect([early.status, early.data.code]).toEqual([409, "invalid_state"])
      await execute(f1.data.refund.id)
      // A replayed execute does not refund twice.
      await pp(`/refunds/${f1.data.refund.id}/execute`, { store_id: STORE })
      const closed = await transition(r, "closed")
      expect(closed.data.return_request.status).toBe("closed")
      expect(await ledgerRefunds(o.order_id)).toEqual([-A_UNIT])
    })
  },
})
