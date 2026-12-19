import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
  PriceListStatus,
  PriceListType,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createPriceListsWorkflow,
  createPromotionsWorkflow,
} from "@medusajs/medusa/core-flows"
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
import { createLinkedFulfillment } from "./helpers/paid-order"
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
import type { RoutingOffer } from "../../src/lib/order-ops/routing"
import {
  SUPPLIER_ORDER_CONNECTORS_KEY,
  singleConnectorRegistry,
} from "../../src/lib/supplier-orders/registry"
import { SimulationSupplierOrderConnector } from "../../src/lib/supplier-orders/simulation"
import { ensureInvoice } from "../../src/lib/invoicing/issue"
import {
  releaseSupplierCancelledReservations,
  reReserveRoutedLines,
} from "../../src/lib/supplier-orders/release-cancelled"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import { INVOICING_MODULE } from "../../src/modules/invoicing"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch"
import { ROUTING_OFFERS_KEY } from "../../src/workflows/supplier-orders/sources"

/**
 * B156-01 whole-tree money journey (opus audit on the megamerge tree).
 *
 * One order through every money path, with the real routes, modules,
 * subscribers and the real `stripe` SDK against the local Stripe FIXTURE
 * server (no key, no network): store cart -> margin floor (store carts take
 * no promotion) -> shipping quote -> Checkout Session -> signed webhook ->
 * paid order -> invoice -> supplier orders (two suppliers) -> partial
 * supplier cancel -> order_cancelled refund -> shipped -> return of the rest
 * -> return refund with the 4.7.2 shipping cap -> dispute (chargeback and won
 * reversal) -> credit notes. Governance, exceptions and routing offers are
 * fake ports (their own specs cover them); the simulation connector stands
 * in for the supplier.
 *
 * Invariants checked at the end: one money figure to the cent across cart,
 * Stripe, order, payment, invoice, credit notes and ledger; refunds never
 * above the captured money; ledger rows never change (append only, a status
 * change or a won dispute is a NEW entry); each Medusa reservation released
 * at most once. Every expected number is computed from the scenario.
 */

applyTestEnv()
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "100000"
process.env.SUPPLIER_ORDERS_ADMIN_RATE_LIMIT = "100000"
process.env.MAIL_TRANSPORT = "memory"
process.env.LEGAL_SELLER_NAME = "Example Handel B.V."
process.env.LEGAL_SELLER_STREET = "Teststraat 1"
process.env.LEGAL_SELLER_POSTAL_CODE = "1011 AA"
process.env.LEGAL_SELLER_CITY = "Amsterdam"
process.env.LEGAL_SELLER_COUNTRY = "NL"
process.env.LEGAL_SELLER_VAT_ID = "NL000000000B01"
jest.setTimeout(300 * 1000)

const SKU_A = "DEMO-MUG-STD"
const SKU_B = "DEMO-NOTE-A5"
const PP = "/admin/ac/post-purchase"
const SO = "/admin/ac/supplier-orders"
const stripe = new StripeFixtureServer()

beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

class AllowGovernance implements GovernancePort {
  calls: AuthorizeRequest[] = []
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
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

/**
 * The simulation supplier, but no parcel until the journey says so: the
 * order-ops sweep would otherwise sync a shipment before the partial cancel.
 */
class NoParcelConnector extends SimulationSupplierOrderConnector {
  async getFulfilments() {
    return []
  }
}

const cents = (major: unknown) => Math.round(Number(major) * 100)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let seed: SeedResult
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let keyN = 0
    const variants: Record<string, string> = {}
    const prices: Record<string, number> = {}
    const ok = { validateStatus: () => true }
    const shop = () => ({
      headers: { "x-publishable-api-key": seed.publishable_key },
    })
    const sget = (p: string) => api.get(p, { ...ok, ...shop() })
    const spost = (p: string, b: unknown = {}) =>
      api.post(p, b, { ...ok, ...shop() })
    const apost = (p: string, b: unknown) => api.post(p, b, { ...ok, ...admin })
    const aget = (p: string) => api.get(p, { ...ok, ...admin })
    const key = () => `journey-${Date.now()}-${++keyN}`
    const store = () => seed.sales_channel_id
    const deliver = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
    const ledger = () => container.resolve(FINANCE_LEDGER_MODULE) as any
    const settle = async (n = 10) => {
      for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 150))
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id", "sku", "prices.amount", "prices.currency_code"],
        filters: { sku: [SKU_A, SKU_B] },
      })
      for (const v of data as any[]) {
        variants[v.sku] = v.id
        prices[v.sku] = cents(
          v.prices.find((p: any) => p.currency_code === "eur").amount
        )
      }
      // The seeded channel becomes a store: its price list (at the seeded
      // prices, so the floor is the price) and its profile.
      const { result } = await createPriceListsWorkflow(container).run({
        input: {
          price_lists_data: [
            {
              title: "Journey store prices",
              description: "B156-01",
              type: PriceListType.OVERRIDE,
              status: PriceListStatus.ACTIVE,
              rules: { sales_channel_id: [store()] },
              prices: [SKU_A, SKU_B].map((sku) => ({
                variant_id: variants[sku],
                currency_code: "eur",
                amount: prices[sku] / 100,
              })),
            } as never,
          ],
        },
      })
      await (container.resolve(STORE_LAUNCH_MODULE) as any).insertStoreProfile({
        sales_channel_id: store(),
        publishable_key_id: "apk_journey",
        price_list_id: result[0].id,
        market: "nl",
        locales: ["nl-NL"],
        storefront_url: "https://journey.example.test",
      })
      await createPromotionsWorkflow(container).run({
        input: {
          promotionsData: [
            {
              code: "JOURNEY10",
              type: "standard",
              status: "active",
              application_method: {
                type: "percentage",
                target_type: "order",
                allocation: "across",
                value: 10,
                currency_code: "eur",
              },
            } as never,
          ],
        },
      })
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "money-journey@example.test" })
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
    })

    beforeEach(() => {
      container = getContainer()
      stripe.reset()
      container.register(GOVERNANCE_PORT_KEY, asValue(new AllowGovernance()))
      container.register(
        EXCEPTION_PORT_KEY,
        asValue(new RecordingExceptionPort())
      )
      // Two suppliers: A's line and B's line go to separate supplier orders.
      const offer = (sku: string, supplier_id: string): RoutingOffer => ({
        variant_id: variants[sku],
        supplier_id,
        supplier_variant_ref: `SIM-${sku}`,
        supplier_active: true,
        link_quarantined: false,
        sellable: "in_stock",
        stock_observed_at: new Date().toISOString(),
        cost_minor: 300,
        cost_currency: "eur",
        approved_cost_minor: 300,
        cost_alert_threshold_bp: 1000,
        ships_to: ["NL", "DE"],
        reliability_bp: null,
        preferred: false,
      })
      container.register(
        ROUTING_OFFERS_KEY,
        asValue({
          offersFor: async () => [
            offer(SKU_A, "sup_journey_a"),
            offer(SKU_B, "sup_journey_b"),
          ],
        })
      )
      container.register(
        SUPPLIER_ORDER_CONNECTORS_KEY,
        asValue(singleConnectorRegistry(new NoParcelConnector()))
      )
    })

    /** Every ledger row of the order and its supplier orders, oldest first. */
    async function ledgerRows(order_id: string, soIds: string[]) {
      const rows = new Map<string, any>()
      const filters = [
        { order_id },
        ...soIds.map((supplier_order_id) => ({ supplier_order_id })),
      ]
      for (const f of filters) {
        const { entries } = await ledger().listEntries({
          store_id: store(),
          ...f,
          limit: 200,
        })
        for (const e of entries) rows.set(e.id, e)
      }
      return [...rows.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
    }

    /** Medusa reservations of the order's lines. */
    async function reservations(lineIds: string[]) {
      const inventory = container.resolve(Modules.INVENTORY) as any
      const rows = await inventory.listReservationItems(
        { line_item_id: lineIds },
        { take: null }
      )
      return new Map<string, number>(
        lineIds.map((id) => [
          id,
          sum(
            rows
              .filter((r: any) => r.line_item_id === id)
              .map((r: any) => Number(r.quantity))
          ),
        ])
      )
    }

    async function executeRefund(id: string) {
      const ex = await apost(`${PP}/refunds/${id}/execute`, {
        store_id: store(),
      })
      expect([ex.status, ex.data.outcome]).toEqual([200, "succeeded"])
      return ex.data.refund
    }

    it("cart -> floor -> shipping -> paid -> supplier -> partial cancel -> return -> refund (shipping cap) -> dispute -> credit notes: one money figure, append-only ledger, reservations released once", async () => {
      const A = prices[SKU_A]
      const B = prices[SKU_B]

      // ---- cart, margin floor, shipping quote -----------------------------
      const cart = await spost("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(cart.status).toBe(200)
      const cartId = cart.data.cart.id as string
      for (const [sku, quantity] of [
        [SKU_A, 2],
        [SKU_B, 1],
      ] as const) {
        const add = await spost(`/store/carts/${cartId}/line-items`, {
          variant_id: variants[sku],
          quantity,
        })
        expect(add.status).toBe(200)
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
      // Margin floor: a store cart takes no promotion (AG-007-20b), checked
      // before Medusa applies anything.
      const promo = await spost(`/store/carts/${cartId}/promotions`, {
        promo_codes: ["JOURNEY10"],
      })
      expect([promo.status, promo.data.code]).toEqual([
        409,
        "below_store_price",
      ])
      const opts = await sget(`/store/shipping-options?cart_id=${cartId}`)
      expect(opts.status).toBe(200)
      const option = opts.data.shipping_options[0]
      const QUOTE = cents(
        option.amount ?? option.calculated_price?.calculated_amount
      )
      expect(QUOTE).toBeGreaterThan(0)
      const withShipping = await spost(
        `/store/carts/${cartId}/shipping-methods`,
        { option_id: option.id }
      )
      expect(withShipping.status).toBe(200)
      const priced = withShipping.data.cart
      const LINES = 2 * A + B
      const TOTAL = LINES + QUOTE
      expect(cents(priced.discount_total)).toBe(0)
      expect(cents(priced.shipping_total)).toBe(QUOTE)
      expect(cents(priced.total)).toBe(TOTAL)

      // ---- Checkout Session -> signed webhook -> paid order ---------------
      const started = await spost(`/store/ac/checkout/${cartId}/start`)
      expect(started.status).toBe(200)
      const csId = [...stripe.sessions.keys()][0]
      const session = stripe.markPaid(csId)
      expect(session.amount_total).toBe(TOTAL)
      const { payload, header } = signedEvent(
        "checkout.session.completed",
        session
      )
      expect((await deliver(payload, header)).status).toBe(200)
      // A replayed event changes nothing.
      expect((await deliver(payload, header)).status).toBe(200)
      const [link] = await waitFor(async () => {
        const l = await ordersForCart(container, cartId)
        return l.length ? l : null
      })
      const order_id = link.order_id as string
      expect(await ordersForCart(container, cartId)).toHaveLength(1)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const order = await waitFor(async () => {
        const { data } = await query.graph({
          entity: "order",
          fields: [
            "id",
            "total",
            "shipping_total",
            "items.id",
            "items.variant_id",
            "items.quantity",
            "items.total",
            "payment_collections.payments.amount",
            "payment_collections.payments.captured_at",
          ],
          filters: { id: order_id },
        })
        const o = data[0]
        return o?.payment_collections?.[0]?.payments?.[0]?.captured_at
          ? o
          : null
      })
      const lineOf = (sku: string) =>
        order.items.find((i: any) => i.variant_id === variants[sku])
      const lineA = lineOf(SKU_A).id as string
      const lineB = lineOf(SKU_B).id as string
      expect(cents(order.total)).toBe(TOTAL)
      expect(cents(order.shipping_total)).toBe(QUOTE)
      expect(cents(lineOf(SKU_A).total)).toBe(2 * A)
      expect(cents(lineOf(SKU_B).total)).toBe(B)
      expect(cents(order.payment_collections[0].payments[0].amount)).toBe(TOTAL)
      const PI = session.payment_intent as string

      // Reservations: one per line at its quantity.
      expect(await reservations([lineA, lineB])).toEqual(
        new Map([
          [lineA, 2],
          [lineB, 1],
        ])
      )

      // Invoice: the captured money to the cent.
      const { invoice } = await ensureInvoice(container, order_id)
      expect(invoice.gross_minor).toBe(TOTAL)

      // Ledger: one customer_capture_ref for the captured money.
      const captureRefs = await waitFor(async () => {
        const rows = (await ledgerRows(order_id, [])).filter(
          (e) => e.kind === "customer_capture_ref"
        )
        return rows.length ? rows : null
      })
      expect(captureRefs.map((e: any) => Number(e.amount_minor))).toEqual([
        TOTAL,
      ])
      const snapshots: any[][] = [await ledgerRows(order_id, [])]

      // ---- supplier orders: two suppliers, both accepted -----------------
      const created = await apost(SO, { store_id: store(), order_id })
      expect(created.status).toBe(201)
      expect(created.data.supplier_orders).toHaveLength(2)
      const sos: any[] = []
      for (const so of created.data.supplier_orders as any[]) {
        const read = await aget(`${SO}/${so.id}?store_id=${store()}`)
        sos.push(read.data.supplier_order)
      }
      const soOf = (line: string) =>
        sos.find((s) => s.items.some((i: any) => i.order_line_id === line))
      const soA = soOf(lineA)
      const soB = soOf(lineB)
      expect(soA.id).not.toBe(soB.id)
      // Order-ops may already be submitting them (order placed): a submit
      // that finds one busy or accepted is refused, never re-sent.
      for (const so of [soA, soB]) {
        const r = await apost(`${SO}/${so.id}/submit`, { store_id: store() })
        expect([200, 409]).toContain(r.status)
        await waitFor(async () => {
          const read = await aget(`${SO}/${so.id}?store_id=${store()}`)
          return read.data.supplier_order?.status === "accepted" ? true : null
        })
      }
      const soIds = [soA.id, soB.id]
      snapshots.push(await ledgerRows(order_id, soIds))

      // ---- partial supplier cancel: B's supplier order --------------------
      const cancel = await apost(`${SO}/${soB.id}/cancel`, {
        store_id: store(),
        reason_code: "supplier_out_of_stock",
      })
      expect([cancel.status, cancel.data.result]).toEqual([200, "cancelled"])
      // The customer gets B back: an order_cancelled refund of B's line.
      const cancelRefund = await apost(`${PP}/refunds`, {
        store_id: store(),
        order_id,
        amount_minor: B,
        currency: "eur",
        reason_code: "order_cancelled",
        idempotency_key: key(),
      })
      expect(cancelRefund.status).toBe(201)
      const r1 = await executeRefund(cancelRefund.data.refund.id)
      await settle()
      snapshots.push(await ledgerRows(order_id, soIds))
      // B's reservation is released exactly once (B never ships); A's stays
      // until A ships.
      const afterCancel = await waitFor(async () => {
        const r = await reservations([lineA, lineB])
        return r.get(lineB) === 0 ? r : null
      })
      expect(afterCancel.get(lineA)).toBe(2)
      // A replay of the release finds nothing left to release.
      expect(
        await releaseSupplierCancelledReservations(container, store(), order_id)
      ).toEqual([])

      // ---- A ships; the customer returns both A units ---------------------
      await createLinkedFulfillment(container, order_id)
      const ret = await apost(`${PP}/returns`, {
        store_id: store(),
        order_id,
        lines: [{ order_line_id: lineA, quantity: 2 }],
        reason_code: "changed_mind",
        idempotency_key: key(),
      })
      expect(ret.status).toBe(201)
      const retId = ret.data.return_request.id as string
      expect(
        (
          await apost(`${PP}/returns/${retId}/decide`, {
            store_id: store(),
            decision: "authorise",
            reason_code: "checked",
          })
        ).data.return_request?.status
      ).toBe("authorised")
      for (const [to, extra] of [
        ["in_transit", { supplier_return_ref: "RMA-journey" }],
        ["received", { evidence_ref: "scan:journey" }],
      ] as const) {
        const tr = await apost(`${PP}/returns/${retId}/transition`, {
          store_id: store(),
          to,
          reason_code: "update",
          ...extra,
        })
        expect(tr.data.return_request?.status).toBe(to)
      }
      // Full withdrawal (B supplier-cancelled and refunded, A returned): the
      // cap is A's lines plus the shipping paid (4.7.2), not one cent more.
      const capped = await apost(`${PP}/refunds`, {
        store_id: store(),
        order_id,
        amount_minor: 2 * A + QUOTE + 1,
        currency: "eur",
        reason_code: "customer_return",
        return_request_id: retId,
        idempotency_key: key(),
      })
      expect(capped.status).toBe(409)
      const returnRefund = await apost(`${PP}/refunds`, {
        store_id: store(),
        order_id,
        amount_minor: 2 * A + QUOTE,
        currency: "eur",
        reason_code: "customer_return",
        return_request_id: retId,
        idempotency_key: key(),
      })
      expect(returnRefund.status).toBe(201)
      const r2 = await executeRefund(returnRefund.data.refund.id)
      await settle()
      // Everything captured is refunded: one more cent is refused.
      const over = await apost(`${PP}/refunds`, {
        store_id: store(),
        order_id,
        amount_minor: 1,
        currency: "eur",
        reason_code: "goodwill",
        idempotency_key: key(),
      })
      expect(over.status).toBe(409)
      snapshots.push(await ledgerRows(order_id, soIds))

      // ---- dispute: a chargeback, then won (reversal as a NEW entry) ------
      const occurred_at = new Date().toISOString()
      await ledger().record({
        store_id: store(),
        order_id,
        kind: "chargeback",
        amount_minor: -TOTAL,
        currency: "eur",
        status: "confirmed",
        source: "stripe_test",
        source_ref: `stripe_test:dp_${PI.slice(-8)}`,
        idempotency_key: `${store()}:chargeback:${order_id}:v1`,
        occurred_at,
        recorded_by: "b156-01",
      })
      const recon = async () => {
        const run = await apost("/admin/ac/finance/reconciliations", {
          store_id: store(),
          from: new Date(Date.now() - 3_600_000).toISOString(),
          to: new Date(Date.now() + 60_000).toISOString(),
          order_ids: [order_id],
        })
        expect(run.status).toBe(201)
        return (run.data.discrepancies as any[]).map((d) => d.code)
      }
      // Refunded in full AND charged back: recon must flag it.
      expect(await recon()).toContain("chargebacks_exceed_captures")
      await ledger().record({
        store_id: store(),
        order_id,
        kind: "chargeback_reversal",
        amount_minor: TOTAL,
        currency: "eur",
        status: "confirmed",
        source: "stripe_test",
        source_ref: `stripe_test:dp_${PI.slice(-8)}:won`,
        idempotency_key: `${store()}:chargeback_reversal:${order_id}:v1`,
        occurred_at: new Date().toISOString(),
        recorded_by: "b156-01",
      })
      expect(await recon()).not.toContain("chargebacks_exceed_captures")
      snapshots.push(await ledgerRows(order_id, soIds))

      // ---- credit notes ----------------------------------------------------
      const invoices = await waitFor(async () => {
        const rows = await (
          container.resolve(INVOICING_MODULE) as any
        ).listForOrder(store(), order_id)
        return rows.filter((r: any) => r.series !== "invoice").length === 2
          ? rows
          : null
      })
      const notes = invoices.filter((r: any) => r.series !== "invoice")
      expect(
        notes
          .map((n: any) => n.gross_minor)
          .sort((a: number, b: number) => a - b)
      ).toEqual([-(2 * A + QUOTE), -B].sort((a, b) => a - b))
      for (const n of notes) expect(n.original_invoice_id).toBe(invoice.id)

      // ---- invariants -------------------------------------------------------
      const final = await ledgerRows(order_id, soIds)
      // Append only: every earlier row is still there, unchanged.
      for (const snap of snapshots) {
        for (const row of snap) {
          expect(final.find((e) => e.id === row.id)).toEqual(row)
        }
      }
      expect(
        final.some((e) => e.kind === "correction" && e.amount_minor === 0)
      ).toBe(false)
      const net = (kind: string) =>
        sum(
          final
            .filter((e) => e.kind === kind)
            .map((e) => Number(e.amount_minor))
        ) +
        sum(
          final
            .filter(
              (c) =>
                c.kind === "correction" &&
                final.find((e) => e.id === c.corrects_entry_id)?.kind === kind
            )
            .map((c) => Number(c.amount_minor))
        )
      const refundsStripe = sum(
        [...stripe.refunds.values()].map((r: any) => r.amount)
      )
      const refundsLedger = -net("customer_refund_ref")
      const refundsMedusa = sum([r1, r2].map((r: any) => r.amount_minor))
      const creditNotes = -sum(notes.map((n: any) => n.gross_minor))
      expect(net("customer_capture_ref")).toBe(TOTAL)
      expect([
        refundsStripe,
        refundsLedger,
        refundsMedusa,
        creditNotes,
      ]).toEqual([TOTAL, TOTAL, TOTAL, TOTAL])
      expect(refundsStripe).toBeLessThanOrEqual(session.amount_total)
      expect(
        [...stripe.refunds.values()].every((r: any) => r.payment_intent === PI)
      ).toBe(true)
      expect(net("chargeback") + net("chargeback_reversal")).toBe(0)
      // Supplier side: both costs booked once; B's cost comes back.
      const soLedger = (id: string) =>
        final.filter((e) => e.supplier_order_id === id).map((e) => e.kind)
      expect(
        soLedger(soA.id).filter((k) => k === "supplier_cost")
      ).toHaveLength(1)
      expect(soLedger(soB.id)).toEqual(
        expect.arrayContaining(["supplier_cost", "supplier_refund"])
      )
      // Reservations: A consumed by the shipment or still held, B released
      // once (never negative, never twice).
      const end = await reservations([lineA, lineB])
      expect(end.get(lineB)).toBe(0)
      // No refund request is still open.
      const list = await aget(
        `${PP}/refunds?store_id=${store()}&order_id=${order_id}`
      )
      if (list.status === 200)
        expect(
          (list.data.refunds as any[]).every((r) => r.status === "succeeded")
        ).toBe(true)
    })

    it("a line cancelled at one supplier and re-routed is reserved again, once (IR-W2-172 M1)", async () => {
      const cart = await spost("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      const cartId = cart.data.cart.id as string
      for (const [sku, quantity] of [
        [SKU_A, 1],
        [SKU_B, 2],
      ] as const)
        expect(
          (
            await spost(`/store/carts/${cartId}/line-items`, {
              variant_id: variants[sku],
              quantity,
            })
          ).status
        ).toBe(200)
      await spost(`/store/carts/${cartId}`, {
        email: TEST_EMAIL,
        shipping_address: NL_ADDRESS,
        billing_address: NL_ADDRESS,
      })
      const opts = await sget(`/store/shipping-options?cart_id=${cartId}`)
      await spost(`/store/carts/${cartId}/shipping-methods`, {
        option_id: opts.data.shipping_options[0].id,
      })
      expect((await spost(`/store/ac/checkout/${cartId}/start`)).status).toBe(
        200
      )
      const session = stripe.markPaid([...stripe.sessions.keys()][0])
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
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "order",
        fields: ["items.id", "items.variant_id"],
        filters: { id: order_id },
      })
      const lineB = data[0].items.find(
        (i: any) => i.variant_id === variants[SKU_B]
      ).id as string
      // Medusa's completeCart reserves stock in a step after the order row
      // exists (parallel with the links), so wait for the reservation.
      await waitFor(async () =>
        (await reservations([lineB])).get(lineB) === 2 ? true : null
      )
      // Order-ops routes the placed order on its own (order.placed): wait
      // until it has, or its routing would run after the cancel below and
      // create the next generation itself, racing the manual re-route.
      const PRE_ROUTING = [
        "received",
        "payment_pending",
        "payment_verified",
        "eligibility_pending",
        "ready_for_routing",
      ]
      await waitFor(async () => {
        const s = (
          await aget(`/admin/ac/order-ops/${order_id}?store_id=${store()}`)
        ).data?.order_ops?.status
        return typeof s === "string" && !PRE_ROUTING.includes(s) ? s : null
      })

      // Routed already: the create is idempotent and returns them (200).
      const created = await apost(SO, { store_id: store(), order_id })
      expect(created.status).toBe(200)
      let soB: any
      for (const so of created.data.supplier_orders as any[]) {
        const read = await aget(`${SO}/${so.id}?store_id=${store()}`)
        if (
          read.data.supplier_order.items.some(
            (i: any) => i.order_line_id === lineB
          )
        )
          soB = read.data.supplier_order
      }
      await apost(`${SO}/${soB.id}/submit`, { store_id: store() })
      await waitFor(async () => {
        const read = await aget(`${SO}/${soB.id}?store_id=${store()}`)
        return read.data.supplier_order?.status === "accepted" ? true : null
      })
      const cancel = await apost(`${SO}/${soB.id}/cancel`, {
        store_id: store(),
        reason_code: "supplier_out_of_stock",
      })
      expect([cancel.status, cancel.data.result]).toEqual([200, "cancelled"])
      await waitFor(async () =>
        (await reservations([lineB])).get(lineB) === 0 ? true : null
      )

      // Re-route: a new supplier-order generation for line B.
      const again = await apost(SO, { store_id: store(), order_id })
      expect(again.status).toBe(201)
      const fresh = (again.data.supplier_orders as any[]).filter(
        (s) => s.id !== soB.id && s.status !== "cancelled"
      )
      expect(fresh.length).toBeGreaterThan(0)
      await waitFor(async () =>
        (await reservations([lineB])).get(lineB) === 2 ? true : null
      )
      // A replay reserves nothing more.
      for (const s of fresh)
        expect(await reReserveRoutedLines(container, store(), s.id)).toEqual([])
      await settle(4)
      expect((await reservations([lineB])).get(lineB)).toBe(2)
    })
  },
})
