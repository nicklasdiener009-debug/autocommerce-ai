import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { createSalesChannelsWorkflow } from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { dayOf } from "../../src/lib/analytics/read"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"

/**
 * AG-009-07: one set of seeded orders must give the same money in every
 * view, to the cent, per store and overall:
 *   Medusa (truth for customer money) -> finance ledger -> reconciliation
 *   run -> commerce_analytics measurement report -> control-centre reads
 *   (ledger entry list, per-order totals and the CSV export).
 * Medusa payments use the built-in system provider (no Stripe, no network):
 * SIMULATED customer money that is real Medusa payment data. The report
 * counts that provider and says so (AG-008-06, commerce-operations.md
 * 4.7.1); no payment is relabelled. Chargebacks and reversals live in the
 * ledger only and must show in reconciliation and the report; refunds for
 * the report are entered once per order and split by refund-split-v1.
 * Every expected number below is computed by the test from the scenario
 * table, never read back from the code under test.
 */

applyTestEnv()
process.env.FINANCE_ADMIN_RATE_LIMIT = "1000"
process.env.EXCEPTIONS_ADMIN_RATE_LIMIT = "1000"
process.env.MEASUREMENT_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(300 * 1000)

const SKU = "DEMO-MUG-STD"
const VAT_BP = { nl: 2100, de: 1900 } as const
const UNIT_COST = 350 // supplier cost per unit, excluding VAT
const UNIT_SHIP = 295 // supplier shipping per unit
const FEE_BP = 150
const FEE_FIXED = 25

type Market = "nl" | "de"
type Scenario = {
  key: string
  store: "A" | "B"
  market: Market
  lines: { qty: number; unit: number }[]
  /** Customer-paid shipping in cents, VAT included (income under order-contribution-v2). */
  ship: number
  /** Cumulative shipping refund, VAT included, entered once (4.7.2). */
  shipRefund?: number
  /** Partial or full refunds made in Medusa, in cents. */
  refunds?: number[]
  cancel?: boolean
  /** Chargeback booked in the ledger only (Medusa has no refund for it). */
  chargeback?: number
  /** Chargeback reversal (won dispute), ledger only, money back in. */
  reversal?: number
  /** Order refund on the lines, VAT included, entered once (refund-split-v1). */
  orderRefund?: number
  /**
   * Expected split per line, worked out by hand (4.7.1 worked example), as
   * [line total, gross share, share without VAT].
   */
  split?: [number, number, number][]
}

const SCENARIOS: Scenario[] = [
  {
    key: "a1",
    store: "A",
    market: "nl",
    lines: [{ qty: 2, unit: 1295 }],
    ship: 0,
  },
  {
    key: "a2",
    store: "A",
    market: "nl",
    lines: [{ qty: 3, unit: 999 }],
    ship: 250,
    refunds: [500, 233],
    shipRefund: 100,
  },
  {
    key: "a3",
    store: "A",
    market: "nl",
    lines: [{ qty: 1, unit: 1999 }],
    ship: 0,
    refunds: [1999],
    cancel: true,
    orderRefund: 1999,
    split: [[1999, 1999, 1652]],
  },
  {
    key: "a4",
    store: "A",
    market: "de",
    lines: [{ qty: 4, unit: 777 }],
    ship: 0,
    refunds: [777],
    orderRefund: 777,
    split: [[3108, 777, 653]],
  },
  {
    key: "a5",
    store: "A",
    market: "nl",
    lines: [{ qty: 2, unit: 2450 }],
    ship: 0,
    chargeback: 4900,
  },
  {
    key: "a6",
    store: "A",
    market: "nl",
    lines: [
      { qty: 1, unit: 333 },
      { qty: 2, unit: 501 },
    ],
    ship: 0,
    refunds: [250],
    orderRefund: 250,
    split: [
      [333, 62, 51],
      [1002, 188, 156],
    ],
  },
  {
    key: "b1",
    store: "B",
    market: "nl",
    lines: [{ qty: 5, unit: 333 }],
    ship: 495,
    refunds: [111],
    shipRefund: 495,
  },
  {
    key: "b2",
    store: "B",
    market: "nl",
    lines: [{ qty: 1, unit: 99 }],
    ship: 0,
  },
  {
    key: "b3",
    store: "B",
    market: "de",
    lines: [{ qty: 3, unit: 3333 }],
    ship: 0,
    refunds: [3333],
    orderRefund: 3333,
    split: [[9999, 3333, 2801]],
  },
  {
    key: "b4",
    store: "B",
    market: "de",
    lines: [{ qty: 1, unit: 2000 }],
    ship: 0,
    chargeback: 2000,
    reversal: 2000,
  },
]

/** Negation without -0. */
const neg = (n: number) => 0 - n
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const gross = (s: Scenario) => sum(s.lines.map((l) => l.qty * l.unit))
const captured = (s: Scenario) => gross(s) + s.ship
const refunded = (s: Scenario) => sum(s.refunds ?? [])
const units = (s: Scenario) => sum(s.lines.map((l) => l.qty))
/** Net chargebacks (money out positive here): chargeback minus reversal. */
const charged = (s: Scenario) => (s.chargeback ?? 0) - (s.reversal ?? 0)
/** order-contribution-v1: ceil(total * bp / 10000) + fixed, once per order. */
const fee = (s: Scenario) =>
  Math.ceil((captured(s) * FEE_BP) / 10000) + FEE_FIXED
/** Net price of a gross amount, half up (contribution-v1). */
const netOf = (g: number, bp: number) => {
  const d = 10000 + bp
  return Math.floor((2 * g * 10000 + d) / (2 * d))
}
/**
 * order-contribution-v2 shipping income without VAT, after the shipping
 * refund (one method per order, so its share is the whole refund).
 */
const shipNet = (s: Scenario) =>
  netOf(s.ship, VAT_BP[s.market]) - netOf(s.shipRefund ?? 0, VAT_BP[s.market])

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let variant_id = ""
    let product_id = ""
    const stores = { A: "", B: "" }
    const orderId: Record<string, string> = {}
    const lineIds: Record<string, string[]> = {}
    const lineTotals: Record<string, number[]> = {}
    const refundSplit: Record<string, any[]> = {}
    const ok = { validateStatus: () => true }
    const get = (p: string) => api.get(p, { ...ok, ...admin })
    const post = (p: string, b: unknown) => api.post(p, b, { ...ok, ...admin })
    const today = dayOf(new Date())
    const query = () =>
      container.resolve(ContainerRegistrationKeys.QUERY) as any
    const pg = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
    const ledger = () => container.resolve(FINANCE_LEDGER_MODULE) as any
    const major = (cents: number) => cents / 100
    const ofStore = (s: "A" | "B") => SCENARIOS.filter((x) => x.store === s)
    const ALL_STORES = ["A", "B"] as const
    const period = () => ({
      from: new Date(Date.now() - 2 * 86400_000).toISOString(),
      to: new Date(Date.now() + 2 * 86400_000).toISOString(),
    })

    async function placeOrder(s: Scenario) {
      const sales_channel_id = stores[s.store]
      const order = (await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id,
        region_id: seed.region_ids[s.market],
        items: s.lines.map((l) => ({
          title: "Mug",
          quantity: l.qty,
          unit_price: major(l.unit),
          is_tax_inclusive: true,
          product_id,
          variant_id,
          tax_lines: [
            {
              code: "vat",
              rate: VAT_BP[s.market] / 100,
              description: "VAT",
              provider_id: "system",
            },
          ],
        })),
        ...(s.ship > 0
          ? {
              shipping_methods: [
                {
                  name: "Ship",
                  amount: major(s.ship),
                  is_tax_inclusive: true,
                  tax_lines: [
                    {
                      code: "vat",
                      rate: VAT_BP[s.market] / 100,
                      description: "VAT",
                      provider_id: "system",
                    },
                  ],
                },
              ],
            }
          : {}),
      } as any)) as unknown as { id: string }
      const payments = container.resolve(Modules.PAYMENT)
      const total = major(captured(s))
      const [pc] = await payments.createPaymentCollections([
        { currency_code: "eur", amount: total },
      ])
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: order.id },
        [Modules.PAYMENT]: { payment_collection_id: pc.id },
      })
      const session = await payments.createPaymentSession(pc.id, {
        provider_id: "pp_system_default",
        amount: total,
        currency_code: "eur",
        data: {},
      })
      const payment = (await payments.authorizePaymentSession(session.id, {}))!
      await payments.capturePayment({ payment_id: payment.id, amount: total })
      for (const r of s.refunds ?? [])
        await payments.refundPayment({
          payment_id: payment.id,
          amount: major(r),
        })
      if (s.cancel)
        await container
          .resolve(Modules.ORDER)
          .updateOrders([{ id: order.id, status: "canceled" }] as any)
      const { data } = await query().graph({
        entity: "order",
        fields: [
          "id",
          "total",
          "items.id",
          "items.total",
          "payment_collections.payments.refunds.id",
          "payment_collections.payments.refunds.amount",
        ],
        filters: { id: order.id },
      })
      orderId[s.key] = order.id
      lineIds[s.key] = data[0].items.map((i: any) => i.id)
      lineTotals[s.key] = data[0].items.map((i: any) =>
        Math.round(Number(i.total) * 100)
      )
      const refs = data[0].payment_collections
        .flatMap((c: any) => c.payments)
        .flatMap((p: any) => p.refunds)
        .map((r: any) => ({
          id: r.id as string,
          cents: Math.round(r.amount * 100),
        }))
      return refs as { id: string; cents: number }[]
    }

    const record = (
      s: Scenario,
      kind: string,
      amount_minor: number,
      n: string,
      source: string,
      source_ref: string,
      extra: Record<string, unknown> = {}
    ) =>
      ledger().record({
        store_id: stores[s.store],
        order_id: orderId[s.key],
        kind,
        amount_minor,
        currency: "eur",
        status: "confirmed",
        source,
        source_ref,
        idempotency_key: `${stores[s.store]}:${kind}:${source}:${s.key}:${n}:v1`,
        occurred_at: new Date().toISOString(),
        recorded_by: "system_test",
        ...extra,
      })

    const enter = (body: Record<string, unknown>) =>
      post("/admin/ac/measurement/entries", {
        source_note_code: "stripe_dashboard",
        ...body,
      })

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const { data: v } = await query().graph({
        entity: "product_variant",
        fields: ["id", "product_id"],
        filters: { sku: SKU },
      })
      variant_id = v[0].id
      product_id = v[0].product_id
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "money-consistency@example.test" })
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
      stores.A = seed.sales_channel_id
      const { result } = await createSalesChannelsWorkflow(container).run({
        input: { salesChannelsData: [{ name: "Money consistency store B" }] },
      })
      stores.B = result[0].id

      // Supplier cost, shipping and payment fee inputs, all from before the orders.
      const past = new Date(Date.now() - 60 * 60 * 1000)
      await pg()("supplier_offer").insert({
        id: "soffer_mc",
        supplier_id: "sup_mc",
        external_variant_id: "ext_mc",
        variant_id,
        product_id,
        cost_currency: "EUR",
        cost_amount_minor: String(UNIT_COST),
        cost_includes_vat: false,
        stock_stale: false,
      })
      await pg()("supplier_variant_link").insert({
        id: "spvar_mc",
        supplier_id: "sup_mc",
        external_variant_id: "ext_mc",
        link_id: "splink_mc",
        external_product_id: "extp_mc",
        product_id,
        variant_id,
      })
      await pg()("supplier_cost_history").insert({
        id: "scost_mc",
        supplier_id: "sup_mc",
        offer_id: "soffer_mc",
        external_variant_id: "ext_mc",
        new_currency: "EUR",
        new_amount_minor: String(UNIT_COST),
        cost_includes_vat: false,
        run_id: "srun_mc",
        reason: "run",
        created_at: past,
        updated_at: past,
      })
      const cost = (
        link_id: string | null,
        market: string,
        kind: string,
        value: string
      ) => ({
        id: `vcost_${market}_${kind}`,
        link_id,
        market,
        kind,
        value,
        entered_by: user.id,
        entered_at: past,
      })
      await pg()("validation_cost_input").insert(
        ["nl", "de"].flatMap((m) => [
          cost("splink_mc", m, "shipping_cost_minor", String(UNIT_SHIP)),
          cost(null, m, "payment_fee_bp", String(FEE_BP)),
          cost(null, m, "payment_fee_fixed_minor", String(FEE_FIXED)),
        ])
      )

      // Orders (Medusa) and the ledger references and costs of each.
      for (const s of SCENARIOS) {
        const refs = await placeOrder(s)
        expect(refs.map((r) => r.cents).sort()).toEqual(
          [...(s.refunds ?? [])].sort()
        )
        await record(
          s,
          "customer_capture_ref",
          captured(s),
          "1",
          "medusa",
          `cap_${s.key}`
        )
        for (const r of refs)
          await record(s, "customer_refund_ref", -r.cents, r.id, "medusa", r.id)
        await record(
          s,
          "payment_fee",
          -fee(s),
          "1",
          "simulation",
          `fee_${s.key}`
        )
        await record(
          s,
          "supplier_cost",
          -UNIT_COST * units(s),
          "1",
          "simulation",
          `cost_${s.key}`,
          {
            supplier_order_id: `so_${s.key}`,
          }
        )
        await record(
          s,
          "supplier_shipping",
          -UNIT_SHIP * units(s),
          "1",
          "simulation",
          `ship_${s.key}`,
          {
            supplier_order_id: `so_${s.key}`,
          }
        )
        if (s.chargeback)
          await record(
            s,
            "chargeback",
            -s.chargeback,
            "1",
            "stripe",
            `cb_${s.key}`
          )
        if (s.reversal)
          await record(
            s,
            "chargeback_reversal",
            s.reversal,
            "2",
            "stripe",
            `cbr_${s.key}`
          )
      }

      // Measurement inputs: refunds are checked until today; each order's
      // refund is entered once, VAT included, and split over its lines.
      expect(
        (
          await enter({
            kind: "refunds_checked_until",
            store_id: stores.A,
            value: today,
          })
        ).status
      ).toBe(201)
      expect(
        (
          await enter({
            kind: "refunds_checked_until",
            store_id: stores.B,
            value: today,
          })
        ).status
      ).toBe(201)
      for (const s of SCENARIOS) {
        if (s.orderRefund === undefined) continue
        const r = await post("/admin/ac/measurement/order-refunds", {
          store_id: stores[s.store],
          order_id: orderId[s.key],
          gross_refund_minor: String(s.orderRefund),
          expected_previous_gross_minor: "0",
          idempotency_key: `refund:${s.key}:1`,
          source_note_code: "stripe_dashboard",
        })
        expect(r.status).toBe(201)
        refundSplit[s.key] = r.data.lines
      }
      // Shipping refunds (4.7.2): the lines' refund stays as entered.
      for (const s of SCENARIOS) {
        if (s.shipRefund === undefined) continue
        const r = await post("/admin/ac/measurement/order-refunds", {
          store_id: stores[s.store],
          order_id: orderId[s.key],
          gross_refund_minor: String(s.orderRefund ?? 0),
          expected_previous_gross_minor: String(s.orderRefund ?? 0),
          shipping_refund_minor: String(s.shipRefund),
          expected_previous_shipping_minor: "0",
          idempotency_key: `refund:${s.key}:ship`,
          source_note_code: "stripe_dashboard",
        })
        expect(r.status).toBe(201)
        expect(r.data.shipping).toHaveLength(1)
        expect(Number(r.data.shipping[0].excl_vat_minor)).toBe(
          netOf(s.shipRefund, VAT_BP[s.market])
        )
      }
    })

    /** Medusa payment truth for a store, read back through Query. */
    async function medusaTotals(store: "A" | "B") {
      const { data } = await query().graph({
        entity: "order",
        fields: [
          "id",
          "payment_collections.payments.captures.amount",
          "payment_collections.payments.refunds.amount",
        ],
        filters: { sales_channel_id: stores[store] },
      })
      let cap = 0
      let ref = 0
      for (const o of data)
        for (const pc of o.payment_collections)
          for (const p of pc.payments) {
            for (const c of p.captures) cap += Math.round(c.amount * 100)
            for (const r of p.refunds) ref += Math.round(r.amount * 100)
          }
      return { captured: cap, refunded: ref, orders: data.length }
    }

    const expected = (store: "A" | "B") => {
      const list = ofStore(store)
      const e = {
        orders: list.length,
        captured: sum(list.map(captured)),
        refunded: sum(list.map(refunded)),
        chargebacks: sum(list.map(charged)),
        fees: sum(list.map(fee)),
        supplier_cost: sum(list.map((s) => UNIT_COST * units(s))),
        supplier_shipping: sum(list.map((s) => UNIT_SHIP * units(s))),
      }
      return {
        ...e,
        net:
          e.captured -
          e.refunded -
          e.chargebacks -
          e.fees -
          e.supplier_cost -
          e.supplier_shipping,
      }
    }

    it("Medusa payments equal the scenario table", async () => {
      for (const st of ALL_STORES) {
        const m = await medusaTotals(st)
        const e = expected(st)
        expect(m).toEqual({
          captured: e.captured,
          refunded: e.refunded,
          orders: e.orders,
        })
      }
    })

    it("ledger totals per store equal Medusa and the scenario table", async () => {
      let overall = 0
      for (const st of ALL_STORES) {
        const e = expected(st)
        const m = await medusaTotals(st)
        const { entries } = await ledger().listEntries({
          store_id: stores[st],
          limit: 1000,
        })
        const by = (k: string) =>
          sum(
            entries
              .filter((x: any) => x.kind === k)
              .map((x: any) => x.amount_minor)
          )
        expect(by("customer_capture_ref")).toBe(m.captured)
        expect(neg(by("customer_refund_ref"))).toBe(m.refunded)
        expect(neg(by("chargeback") + by("chargeback_reversal"))).toBe(
          e.chargebacks
        )
        expect(neg(by("payment_fee"))).toBe(e.fees)
        expect(neg(by("supplier_cost"))).toBe(e.supplier_cost)
        expect(neg(by("supplier_shipping"))).toBe(e.supplier_shipping)
        const net = sum(entries.map((x: any) => x.amount_minor))
        expect(net).toBe(e.net)
        overall += net
      }
      expect(overall).toBe(expected("A").net + expected("B").net)
    })

    it("a reconciliation run per store finds no discrepancy and covers every order", async () => {
      for (const st of ALL_STORES) {
        const r = await post("/admin/ac/finance/reconciliations", {
          store_id: stores[st],
          ...period(),
        })
        expect(r.status).toBe(201)
        expect(r.data.discrepancies).toEqual([])
        expect(r.data.run.summary).toMatchObject({
          orders: expected(st).orders,
          discrepancies: 0,
        })
        const view = await get(
          `/admin/ac/finance/reconciliations/${r.data.run.id}?store_id=${stores[st]}`
        )
        expect(view.status).toBe(200)
        expect(view.data.run?.summary ?? view.data.summary).toMatchObject({
          orders: expected(st).orders,
        })
      }
    })

    it("a one-cent difference in the ledger is reported with its exact amounts", async () => {
      const s = SCENARIOS[0]
      await ledger().record({
        store_id: stores.A,
        order_id: orderId[s.key],
        kind: "customer_refund_ref",
        amount_minor: -1,
        currency: "eur",
        status: "confirmed",
        source: "medusa",
        source_ref: "refund_not_in_medusa",
        idempotency_key: `${stores.A}:stray:1`,
        occurred_at: new Date().toISOString(),
        recorded_by: "system_test",
      })
      const r = await post("/admin/ac/finance/reconciliations", {
        store_id: stores.A,
        ...period(),
      })
      expect(r.status).toBe(201)
      expect(
        r.data.discrepancies.map((d: any) => [
          d.order_id,
          d.code,
          d.expected_minor,
          d.actual_minor,
        ])
      ).toEqual([[orderId[s.key], "refund_ref_unmatched", 0, 1]])
    })

    it("the measurement report agrees with Medusa, the ledger and the scenario table", async () => {
      for (const st of ALL_STORES) {
        for (const market of ["nl", "de"] as const) {
          const list = ofStore(st).filter((s) => s.market === market)
          const r = await get(
            `/admin/ac/measurement/products?store_id=${stores[st]}&market=${market}&from=${today}&to=${today}`
          )
          expect(r.status).toBe(200)
          const m = r.data.measurement
          const products = m.products as any[]
          // Which providers were counted is stated; nothing was left out.
          expect(m.payment_providers.unknown).toEqual([])
          expect(
            m.payment_providers.counted.find(
              (c: any) => c.provider_id === "pp_system_default"
            )
          ).toEqual({
            provider_id: "pp_system_default",
            label: "medusa_system",
            paid_orders: list.length,
            // Captured money, shipping included: what rests on "marked as paid".
            captured_minor: String(sum(list.map(captured))),
          })
          // Chargebacks and reversals: a store line from the ledger.
          const cbOut = sum(list.map((s) => s.chargeback ?? 0))
          const cbIn = sum(list.map((s) => s.reversal ?? 0))
          expect(m.chargebacks).toEqual({
            source: "finance_ledger",
            currency: "eur",
            orders_with_chargebacks: list.filter(
              (s) => s.chargeback || s.reversal
            ).length,
            chargebacks_minor: String(neg(cbOut)),
            reversals_minor: String(cbIn),
            net_minor: String(cbIn - cbOut),
            unconfirmed_entries: 0,
            other_currency_entries: 0,
          })
          // Chargebacks against the orders' captured money (shipping included).
          expect(m.store_totals).toEqual({
            revenue: String(sum(list.map(gross))),
            orders_gross_minor: String(sum(list.map(captured))),
            chargebacks_net_minor: String(cbIn - cbOut),
            orders_gross_after_chargebacks_minor: String(
              sum(list.map(captured)) - sum(list.map(charged))
            ),
            // Customer-paid shipping without VAT, after shipping refunds.
            shipping_revenue_excl_vat_minor: String(sum(list.map(shipNet))),
            flags: [],
          })
          if (list.length === 0) {
            expect(products).toEqual([])
            continue
          }
          expect(products).toHaveLength(1)
          const p = products[0]
          // Revenue = line totals with VAT = captured money without shipping.
          expect(p.revenue).toBe(String(sum(list.map(gross))))
          expect(Number(p.revenue)).toBe(
            sum(list.map(captured)) - sum(list.map((s) => s.ship))
          )
          expect(p.paid_orders).toBe(list.length)
          expect(p.units).toBe(sum(list.map(units)))
          expect(p.total_lines).toBe(sum(list.map((s) => s.lines.length)))
          // order-contribution-v2: every line is complete, shipping orders
          // included (shipping income without VAT, after shipping refunds,
          // supplier shipping still deducted); worked out from the ledger.
          const complete = list
          const fromLedger = sum(
            await Promise.all(
              complete.map(async (s) => {
                const { entries } = await ledger().listEntries({
                  store_id: stores[st],
                  order_id: orderId[s.key],
                  limit: 100,
                })
                const by = (k: string) =>
                  neg(
                    sum(
                      entries
                        .filter((x: any) => x.kind === k)
                        .map((x: any) => x.amount_minor)
                    )
                  )
                const refundsEx = sum((s.split ?? []).map(([, , ex]) => ex))
                return (
                  sum(
                    s.lines.map((l) => netOf(l.qty * l.unit, VAT_BP[market]))
                  ) -
                  by("supplier_cost") -
                  by("supplier_shipping") -
                  by("payment_fee") -
                  refundsEx +
                  shipNet(s)
                )
              })
            )
          )
          expect(p.complete_lines).toBe(
            sum(complete.map((s) => s.lines.length))
          )
          expect(p.contribution_complete_lines).toBe(
            complete.length ? String(fromLedger) : null
          )
          expect(p.reasons).toEqual([])
          expect(p.contribution_total).toBe(String(fromLedger))
        }
      }
    })

    it("a shipping refund is capped by the shipping paid, replays and keeps its precondition (4.7.2)", async () => {
      const b1 = SCENARIOS.find((x) => x.key === "b1") as Scenario
      const rows = async () =>
        (
          await pg()("measurement_order_refund")
            .where({ order_id: orderId.b1 })
            .count("* as n")
        )[0].n
      const before = Number(await rows())
      const base = {
        store_id: stores.B,
        order_id: orderId.b1,
        gross_refund_minor: "0",
        source_note_code: "stripe_dashboard",
      }
      // Above what the customer paid for shipping: refused, nothing written.
      const over = await post("/admin/ac/measurement/order-refunds", {
        ...base,
        expected_previous_gross_minor: "0",
        shipping_refund_minor: String(b1.ship + 1),
        expected_previous_shipping_minor: "0",
        idempotency_key: "refund:b1:ship-over",
      })
      expect([over.status, over.data.code]).toEqual([
        400,
        "refund_exceeds_shipping",
      ])
      // The same request again is a replay.
      const replay = await post("/admin/ac/measurement/order-refunds", {
        ...base,
        expected_previous_gross_minor: "0",
        shipping_refund_minor: String(b1.shipRefund),
        expected_previous_shipping_minor: "0",
        idempotency_key: "refund:b1:ship",
      })
      expect([replay.status, replay.data.replayed]).toEqual([200, true])
      expect(replay.data.refund.shipping_refund_minor).toBe(
        String(b1.shipRefund)
      )
      // A late retry that saw no shipping refund cannot lower it.
      const late = await post("/admin/ac/measurement/order-refunds", {
        ...base,
        expected_previous_gross_minor: "0",
        shipping_refund_minor: "100",
        expected_previous_shipping_minor: "0",
        idempotency_key: "refund:b1:ship-late",
      })
      expect([late.status, late.data.code]).toEqual([
        409,
        "refund_precondition_failed",
      ])
      expect(Number(await rows())).toBe(before)
      // The stored row carries the shipping refund; its entry is per method.
      const { data } = await query().graph({
        entity: "order",
        fields: ["id", "shipping_methods.id"],
        filters: { id: orderId.b1 },
      })
      const method = data[0].shipping_methods[0].id
      const [entryRow] = await pg()("measurement_entry")
        .where({ kind: "refund_minor", order_line_id: method })
        .select("value")
      expect(entryRow.value).toBe(String(netOf(b1.ship, VAT_BP.nl)))
    })

    it("an order refund is split over its lines to the cent (refund-split-v1)", async () => {
      for (const s of SCENARIOS.filter((x) => x.split)) {
        const got = refundSplit[s.key]
        // Same lines, each identified by its total (line order is by ID).
        const byTotal = new Map(
          lineIds[s.key].map((id, i) => [id, lineTotals[s.key][i]])
        )
        expect(
          got
            .map((l: any) => [
              byTotal.get(l.line_id) as number,
              Number(l.gross_minor),
              Number(l.excl_vat_minor),
            ])
            .sort((a: number[], b: number[]) => a[0] - b[0])
        ).toEqual(s.split)
        expect(sum(got.map((l: any) => Number(l.gross_minor)))).toBe(
          s.orderRefund
        )
        // One rate per order here: the lines add up to the credit note.
        expect(sum(got.map((l: any) => Number(l.excl_vat_minor)))).toBe(
          netOf(s.orderRefund as number, VAT_BP[s.market])
        )
      }
      // A refund above the line totals (shipping is not a line) is refused.
      const a2 = SCENARIOS.find((x) => x.key === "a2") as Scenario
      const over = await post("/admin/ac/measurement/order-refunds", {
        store_id: stores.A,
        order_id: orderId.a2,
        gross_refund_minor: String(gross(a2) + 1),
        idempotency_key: "refund:a2:over",
        source_note_code: "stripe_dashboard",
      })
      expect([over.status, over.data.code]).toEqual([
        400,
        "refund_exceeds_lines",
      ])
      // Another store's order is not found.
      const other = await post("/admin/ac/measurement/order-refunds", {
        store_id: stores.B,
        order_id: orderId.a2,
        gross_refund_minor: "1",
        idempotency_key: "refund:a2:other",
        source_note_code: "stripe_dashboard",
      })
      expect([other.status, other.data.code]).toEqual([404, "order_not_found"])
    })

    it("an order refund replay writes nothing and a late retry cannot lower the refund", async () => {
      const a6 = SCENARIOS.find((x) => x.key === "a6") as Scenario
      const refundRows = async () =>
        (
          await pg()("measurement_entry")
            .where({ kind: "refund_minor", order_id: orderId.a6 })
            .count("* as n")
        )[0].n
      const before = Number(await refundRows())
      const body = {
        store_id: stores.A,
        order_id: orderId.a6,
        gross_refund_minor: String(a6.orderRefund),
        expected_previous_gross_minor: "0",
        idempotency_key: "refund:a6:1",
        source_note_code: "stripe_dashboard",
      }
      // Same key, same request: a replay.
      const replay = await post("/admin/ac/measurement/order-refunds", body)
      expect([replay.status, replay.data.replayed]).toEqual([200, true])
      expect(replay.data.refund.gross_refund_minor).toBe(String(a6.orderRefund))
      // Same key, another amount: refused.
      const reused = await post("/admin/ac/measurement/order-refunds", {
        ...body,
        gross_refund_minor: "100",
      })
      expect([reused.status, reused.data.code]).toEqual([
        409,
        "idempotency_key_reused",
      ])
      // A late retry of an older request (it saw no refund yet) is refused.
      const late = await post("/admin/ac/measurement/order-refunds", {
        ...body,
        gross_refund_minor: "100",
        idempotency_key: "refund:a6:late",
      })
      expect([late.status, late.data.code]).toEqual([
        409,
        "refund_precondition_failed",
      ])
      expect(Number(await refundRows())).toBe(before)
      // With the order's current refund as the precondition it is recorded.
      const next = await post("/admin/ac/measurement/order-refunds", {
        ...body,
        gross_refund_minor: String((a6.orderRefund as number) + 50),
        expected_previous_gross_minor: String(a6.orderRefund),
        idempotency_key: "refund:a6:2",
      })
      expect([next.status, next.data.replayed]).toEqual([201, false])
      expect(sum(next.data.lines.map((l: any) => Number(l.gross_minor)))).toBe(
        (a6.orderRefund as number) + 50
      )
      expect(Number(await refundRows())).toBe(before + a6.lines.length)
    })

    it("splits a refund over a taxed and an untaxed line (0 % bucket, AG-008-08)", async () => {
      // Own store, so no other expectation in this suite sees the order.
      const { result } = await createSalesChannelsWorkflow(container).run({
        input: { salesChannelsData: [{ name: "Money consistency store C" }] },
      })
      const storeC = result[0].id
      const line = (unit: number, rate?: number) => ({
        title: "Mug",
        quantity: 1,
        unit_price: major(unit),
        is_tax_inclusive: true,
        product_id,
        variant_id,
        tax_lines:
          rate === undefined
            ? []
            : [
                {
                  code: "vat",
                  rate,
                  description: "VAT",
                  provider_id: "system",
                },
              ],
      })
      const order = (await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: storeC,
        region_id: seed.region_ids.nl,
        items: [line(1210, 21), line(500)],
      } as any)) as unknown as { id: string }
      const r = await post("/admin/ac/measurement/order-refunds", {
        store_id: storeC,
        order_id: order.id,
        gross_refund_minor: "1000",
        expected_previous_gross_minor: "0",
        idempotency_key: "refund:untaxed:1",
        source_note_code: "stripe_dashboard",
      })
      expect(r.status).toBe(201)
      const lines = r.data.lines as any[]
      expect(sum(lines.map((l) => Number(l.gross_minor)))).toBe(1000)
      const byTotal = (g: number) => netOf(g, 2100)
      const taxed = lines.find((l) => Number(l.vat_minor) > 0)
      const untaxed = lines.find((l) => l !== taxed)
      // 1000 over 1210 and 500: 708 and 292 by largest remainder.
      expect(lines.map((l) => Number(l.gross_minor)).sort()).toEqual([292, 708])
      expect(Number(taxed.excl_vat_minor)).toBe(
        byTotal(Number(taxed.gross_minor))
      )
      expect([
        untaxed.gross_minor,
        untaxed.excl_vat_minor,
        untaxed.vat_minor,
      ]).toEqual(["292", "292", "0"])
      const rows = await pg()("measurement_entry")
        .where({ kind: "refund_minor", order_id: order.id })
        .select("value")
      expect(
        rows
          .map((x: any) => Number(x.value))
          .sort((a: number, b: number) => a - b)
      ).toEqual([292, byTotal(708)].sort((a, b) => a - b))
    })

    it("chargebacks above the captured money are reported by recon-v1 with exact amounts", async () => {
      // a2: captured 3247, refunded 733 in Medusa; a chargeback of the rest
      // plus one cent goes one cent over.
      const a2 = SCENARIOS.find((x) => x.key === "a2") as Scenario
      const over = captured(a2) - refunded(a2) + 1
      await record(a2, "chargeback", -over, "9", "stripe", "cb_over")
      // A reversal without its chargeback on a1.
      const a1 = SCENARIOS.find((x) => x.key === "a1") as Scenario
      await record(a1, "chargeback_reversal", 300, "9", "stripe", "cbr_orphan")
      const r = await post("/admin/ac/finance/reconciliations", {
        store_id: stores.A,
        ...period(),
      })
      expect(r.status).toBe(201)
      expect(
        r.data.discrepancies
          .map((d: any) => [
            d.order_id,
            d.code,
            d.expected_minor,
            d.actual_minor,
          ])
          .sort()
      ).toEqual(
        [
          [
            orderId.a2,
            "chargebacks_exceed_captures",
            captured(a2),
            captured(a2) + 1,
          ],
          [orderId.a1, "chargeback_reversal_unmatched", 0, 300],
        ].sort()
      )
    })

    it("an order paid through an unknown provider is flagged in the report, never counted", async () => {
      const b2 = SCENARIOS.find((x) => x.key === "b2") as Scenario
      const { data } = await query().graph({
        entity: "order",
        fields: ["payment_collections.payments.id"],
        filters: { id: orderId.b2 },
      })
      const ids = data[0].payment_collections
        .flatMap((c: any) => c.payments)
        .map((p: any) => p.id)
      await pg()("payment")
        .whereIn("id", ids)
        .update({ provider_id: "pp_unknown_test" })
      const r = await get(
        `/admin/ac/measurement/products?store_id=${stores.B}&market=nl&from=${today}&to=${today}`
      )
      expect(r.status).toBe(200)
      const m = r.data.measurement
      expect(m.payment_providers.unknown).toEqual([
        { provider_id: "pp_unknown_test", uncounted_orders: 1 },
      ])
      const list = ofStore("B").filter((s) => s.market === "nl" && s !== b2)
      expect(m.products[0].paid_orders).toBe(list.length)
      expect(m.store_totals.revenue).toBe(String(sum(list.map(gross))))
    })

    it("the control-centre reads (entry list, per-order totals, CSV) agree per store and overall", async () => {
      let overall = 0
      let overallCsv = 0
      for (const st of ALL_STORES) {
        const e = expected(st)
        const listed = await get(
          `/admin/ac/finance/entries?store_id=${stores[st]}&limit=200`
        )
        expect(listed.status).toBe(200)
        expect(listed.data.count).toBe(listed.data.entries.length)
        const listNet = sum(listed.data.entries.map((x: any) => x.amount_minor))
        expect(listNet).toBe(e.net)

        let perOrder = 0
        for (const s of ofStore(st)) {
          const o = await get(
            `/admin/ac/finance/entries?store_id=${stores[st]}&order_id=${orderId[s.key]}&limit=200`
          )
          expect(o.status).toBe(200)
          const [t] = o.data.totals
          const want =
            captured(s) -
            refunded(s) -
            charged(s) -
            fee(s) -
            (UNIT_COST + UNIT_SHIP) * units(s)
          expect(t.confirmed.net).toBe(want)
          expect(t.confirmed.customer_capture_ref).toBe(captured(s))
          expect(t.confirmed.customer_refund_ref).toBe(neg(refunded(s)))
          expect(t.estimated.net).toBe(0)
          expect(t.pending.net).toBe(0)
          perOrder += t.confirmed.net
        }
        expect(perOrder).toBe(e.net)

        const csv = await api.get(
          `/admin/ac/finance/entries.csv?store_id=${stores[st]}`,
          { ...ok, ...admin }
        )
        expect(csv.status).toBe(200)
        const [head, ...rows] = String(csv.data).trim().split("\r\n")
        const col = head.split(",").indexOf("amount_minor")
        const csvNet = sum(rows.map((r) => Number(r.split(",")[col])))
        expect(csvNet).toBe(e.net)
        overall += listNet
        overallCsv += csvNet
      }
      expect(overall).toBe(expected("A").net + expected("B").net)
      expect(overallCsv).toBe(overall)
    })
  },
})
