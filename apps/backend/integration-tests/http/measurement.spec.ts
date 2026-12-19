import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createSalesChannelsWorkflow,
  linkProductsToSalesChannelWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/medusa/core-flows"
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
import { dayOf } from "../../src/lib/analytics/read"
import { contribution } from "../../src/lib/validation/commercial"

/**
 * Measurement admin API (product-lifecycle.md section 8.1, spike 5.4 tests
 * 1, 2, 5, 7 and 12). Real Postgres and Redis, real orders through the
 * checkout and the locally signed webhook (FIXTURE Stripe). Supplier offer,
 * cost history and validation cost rows are inserted as fixtures. The test
 * runner restores the database after every test, so each starts with the
 * orders `beforeAll` placed and no entries.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/measurement"
const SKU = "DEMO-MUG-STD"
const DE_ADDRESS = {
  first_name: "Testa",
  last_name: "Kundin",
  address_1: "Teststraße 1",
  postal_code: "10115",
  city: "Berlin",
  country_code: "de",
}

const stripe = new StripeFixtureServer()
beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let store2 = ""
    let variant_id = ""
    let product_id = ""
    /** Order and line of the paid NL order of the demo store. */
    let nl = { order_id: "", line_id: "", cart_id: "" }
    const secret: string[] = []
    const ok = { validateStatus: () => true }
    const today = () => dayOf(new Date())

    const get = (p: string, h = admin) =>
      api.get(`${BASE}${p}`, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...h })
    const products = async (store_id: string, market: string, h = admin) => {
      const d = today()
      const r = await get(
        `/products?store_id=${store_id}&market=${market}&from=${d}&to=${d}`,
        h
      )
      expect(r.status).toBe(200)
      return r.data.measurement.products as any[]
    }
    const enter = (body: Record<string, unknown>, h = admin) =>
      post("/entries", { source_note_code: "stripe_dashboard", ...body }, h)
    const checkRefunds = async () =>
      expect(
        (
          await enter({
            kind: "refunds_checked_until",
            store_id: seed.sales_channel_id,
            value: today(),
          })
        ).status
      ).toBe(201)

    const query = () =>
      container.resolve(ContainerRegistrationKeys.QUERY) as any
    const pg = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
    /** Each store has its own publishable key with one channel (cart guard, 7.2). */
    const keys: Record<string, string> = {}
    const store = (channel: string) => ({
      ...ok,
      headers: { "x-publishable-api-key": keys[channel] },
    })

    /** A real order: cart, checkout start, paid at the fixture; webhook `deliveries` times. */
    async function placeOrder(
      market: "nl" | "de",
      sales_channel_id: string,
      deliveries: number
    ) {
      const created = await api.post(
        "/store/carts",
        {
          region_id: seed.region_ids[market],
          sales_channel_id,
          locale: market === "de" ? "de-DE" : "nl-NL",
        },
        store(sales_channel_id)
      )
      expect(created.status).toBe(200)
      const cartId = created.data.cart.id as string
      expect(
        (
          await api.post(
            `/store/carts/${cartId}/line-items`,
            { variant_id, quantity: 2 },
            store(sales_channel_id)
          )
        ).status
      ).toBe(200)
      const address = market === "de" ? DE_ADDRESS : NL_ADDRESS
      expect(
        (
          await api.post(
            `/store/carts/${cartId}`,
            {
              email: TEST_EMAIL,
              shipping_address: address,
              billing_address: address,
            },
            store(sales_channel_id)
          )
        ).status
      ).toBe(200)
      const opts = await api.get(
        `/store/shipping-options?cart_id=${cartId}`,
        store(sales_channel_id)
      )
      expect(
        (
          await api.post(
            `/store/carts/${cartId}/shipping-methods`,
            { option_id: opts.data.shipping_options[0].id },
            store(sales_channel_id)
          )
        ).status
      ).toBe(200)
      const start = await api.post(
        `/store/ac/checkout/${cartId}/start`,
        {},
        store(sales_channel_id)
      )
      expect(start.status).toBe(200)
      secret.push(cartId, start.data.order_ref)
      if (deliveries === 0)
        return { cart_id: cartId, order_id: "", line_id: "" }
      const { data } = await query().graph({
        entity: "cart",
        fields: ["payment_collection.payment_sessions.data"],
        filters: { id: cartId },
      })
      const cs =
        data[0].payment_collection.payment_sessions[0].data.checkout_session_id
      const ev = signedEvent("checkout.session.completed", stripe.markPaid(cs))
      for (let i = 0; i < deliveries; i++) {
        const r = await api.post(WEBHOOK_PATH, ev.payload, {
          ...ok,
          headers: {
            "content-type": "application/json",
            "stripe-signature": ev.header,
          },
          transformRequest: [(d: unknown) => d],
        })
        expect(r.status).toBe(200)
      }
      const [{ order_id }] = await waitFor(async () => {
        const rows = await ordersForCart(container, cartId)
        return rows.length ? rows : null
      })
      // Captured by the webhook path.
      const order = await waitFor(async () => {
        const { data: o } = await query().graph({
          entity: "order",
          fields: [
            "id",
            "customer_id",
            "email",
            "items.id",
            "payment_collections.payments.captured_at",
          ],
          filters: { id: order_id },
        })
        return o[0]?.payment_collections?.[0]?.payments?.[0]?.captured_at
          ? o[0]
          : null
      })
      secret.push(order_id, order.items[0].id, order.email)
      if (order.customer_id) secret.push(order.customer_id)
      return { cart_id: cartId, order_id, line_id: order.items[0].id as string }
    }

    /** Prices, product status and orders: never written by these routes. */
    async function untouchable() {
      const { data: p } = await query().graph({
        entity: "product",
        fields: [
          "id",
          "status",
          "updated_at",
          "variants.price_set.prices.amount",
          "variants.price_set.prices.updated_at",
        ],
        filters: { id: product_id },
      })
      const { data: o } = await query().graph({
        entity: "order",
        fields: [
          "id",
          "status",
          "updated_at",
          "total",
          "items.quantity",
          "items.updated_at",
        ],
        filters: { id: nl.order_id },
      })
      return JSON.stringify([p, o])
    }

    beforeAll(async () => {
      container = getContainer()
      // B140-08: carts outside the stores keep the margin floor too.
      bindMarginFloorFixture(container)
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
        .createUsers({ email: "measurement-routes@example.test" })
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
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "measurement test agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }

      // A second store: its own sales channel on the same key and stock.
      const { result } = await createSalesChannelsWorkflow(container).run({
        input: { salesChannelsData: [{ name: "Measurement second store" }] },
      })
      store2 = result[0].id
      keys[seed.sales_channel_id] = seed.publishable_key
      const pk2 = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "measurement second store",
        type: "publishable",
        created_by: user.id,
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: pk2.id, add: [store2] },
      })
      keys[store2] = pk2.token
      await linkSalesChannelsToStockLocationWorkflow(container).run({
        input: { id: seed.stock_location_id, add: [store2] },
      })
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: store2, add: [product_id] },
      })

      // Supplier cost and validation inputs, all from before the orders.
      const past = new Date(Date.now() - 60 * 60 * 1000)
      await pg()("supplier_offer").insert({
        id: "soffer_meas",
        supplier_id: "sup_meas",
        external_variant_id: "ext_meas",
        variant_id,
        product_id,
        cost_currency: "EUR",
        cost_amount_minor: "350",
        cost_includes_vat: false,
        stock_stale: false,
      })
      await pg()("supplier_variant_link").insert({
        id: "spvar_meas",
        supplier_id: "sup_meas",
        external_variant_id: "ext_meas",
        link_id: "splink_meas",
        external_product_id: "extp_meas",
        product_id,
        variant_id,
      })
      await pg()("supplier_cost_history").insert({
        id: "scost_meas",
        supplier_id: "sup_meas",
        offer_id: "soffer_meas",
        external_variant_id: "ext_meas",
        new_currency: "EUR",
        new_amount_minor: "350",
        cost_includes_vat: false,
        run_id: "srun_meas",
        reason: "run",
        created_at: past,
        updated_at: past,
      })
      const cost = (
        link_id: string | null,
        market: string,
        kind: string,
        value: string,
        at = past
      ) => ({
        id: `vcost_${market}_${kind}_${at.getTime()}`,
        link_id,
        market,
        kind,
        value,
        entered_by: user.id,
        entered_at: at,
      })
      await pg()("validation_cost_input").insert(
        ["nl", "de"].flatMap((m) => [
          cost("splink_meas", m, "shipping_cost_minor", "295"),
          cost(null, m, "payment_fee_bp", "150"),
          cost(null, m, "payment_fee_fixed_minor", "25"),
        ])
      )

      // Orders: NL paid with a webhook delivered three times, DE paid,
      // NL in the second store, and an NL checkout never paid.
      nl = await placeOrder("nl", seed.sales_channel_id, 3)
      await placeOrder("de", seed.sales_channel_id, 1)
      await placeOrder("nl", store2, 1)
      await placeOrder("nl", seed.sales_channel_id, 0)
    })

    beforeEach(() => stripe.reset())

    it("a paid order counts once after a repeated webhook; an unpaid one never (test 1)", async () => {
      const [p, ...rest] = await products(seed.sales_channel_id, "nl")
      expect(rest).toEqual([])
      expect(p.reasons).not.toContain("invalid_line")
      expect(p).toMatchObject({
        product_id,
        store_id: seed.sales_channel_id,
        market: "nl",
        paid_orders: 1,
        settled_orders: 0,
        units: 2,
        revenue: "2590",
        total_lines: 1,
        verdict: "not_enough_data",
        settled_orders_range: null,
        test_data: true,
        not_included: ["returns", "advertising", "overhead"],
        // The real line total (2 x 12.95), so not an invalid_line.
        complete_lines: 0,
        // Refunds not checked yet: never 0, never a total.
        contribution_total: null,
        label: "incomplete",
        reasons: ["refunds_not_checked"],
      })
    })

    it("two stores and two markets never mix (test 2)", async () => {
      const units = async (s: string, m: string) =>
        (await products(s, m)).map((p) => [
          p.store_id,
          p.market,
          p.paid_orders,
          p.units,
        ])
      expect(await units(seed.sales_channel_id, "nl")).toEqual([
        [seed.sales_channel_id, "nl", 1, 2],
      ])
      expect(await units(seed.sales_channel_id, "de")).toEqual([
        [seed.sales_channel_id, "de", 1, 2],
      ])
      expect(await units(store2, "nl")).toEqual([[store2, "nl", 1, 2]])
      expect(await units(store2, "de")).toEqual([])
    })

    it("a later cost, shipping, fee or VAT change does not change an older order (test 5)", async () => {
      await checkRefunds()
      const [before] = await products(seed.sales_channel_id, "nl")
      // € 25.90 incl. 21 %, two units at 3.50 cost and 2.95 shipping, fee once.
      // The order was paid with EUR 4.95 shipping (D-045): the fee is on the
      // captured 30.85, and order-contribution-v2 adds the shipping income
      // without VAT (495 / 1.21 = 409, 4.7.2).
      const fee = Math.ceil((3085 * 150) / 10000) + 25
      const expected =
        BigInt(
          contribution({
            gross_price: 2590n,
            vat_bp: 2100n,
            net_cost: 700n,
            shipping_cost: 590n,
            fee_bp: 0n,
            fee_fixed: BigInt(fee),
          }).contribution
        ) + 409n
      expect(before).toMatchObject({
        contribution_total: String(expected),
        complete_lines: 1,
        reasons: [],
        label: "delayed",
      })

      const now = new Date()
      await pg()("supplier_cost_history").insert({
        id: "scost_meas_later",
        supplier_id: "sup_meas",
        offer_id: "soffer_meas",
        external_variant_id: "ext_meas",
        new_currency: "EUR",
        new_amount_minor: "990",
        cost_includes_vat: false,
        run_id: "srun_meas_2",
        reason: "run",
        created_at: now,
        updated_at: now,
      })
      await pg()("validation_cost_input").insert(
        [
          ["splink_meas", "shipping_cost_minor", "999"],
          [null, "payment_fee_bp", "900"],
          [null, "payment_fee_fixed_minor", "99"],
        ].map(([link_id, kind, value]) => ({
          id: `vcost_later_${kind}`,
          link_id,
          market: "nl",
          kind,
          value,
          entered_by: "user_x",
          entered_at: now,
        }))
      )
      const tax = container.resolve(Modules.TAX) as any
      const [region] = await tax.listTaxRegions({ country_code: "nl" })
      const rates = await tax.listTaxRates({ tax_region_id: region.id })
      expect(rates.length).toBeGreaterThan(0)
      await tax.updateTaxRates({ id: rates.map((r: any) => r.id) }, { rate: 9 })

      const [after] = await products(seed.sales_channel_id, "nl")
      expect(after).toEqual(before)
    })

    it("refunds: unknown until checked, 0 after a check, a late refund lowers the month (test 7)", async () => {
      expect((await products(seed.sales_channel_id, "nl"))[0].reasons).toEqual([
        "refunds_not_checked",
      ])
      await checkRefunds()
      const [checked] = await products(seed.sales_channel_id, "nl")
      expect(checked.reasons).toEqual([])
      const r = await enter({
        kind: "refund_minor",
        store_id: seed.sales_channel_id,
        order_id: nl.order_id,
        order_line_id: nl.line_id,
        value: "500",
      })
      expect(r.status).toBe(201)
      const [refunded] = await products(seed.sales_channel_id, "nl")
      expect(BigInt(refunded.contribution_total)).toBe(
        BigInt(checked.contribution_total) - 500n
      )
      // The other store's numbers are not touched.
      expect((await products(store2, "nl"))[0].reasons).toEqual([
        "refunds_not_checked",
      ])
    })

    it("an entered invoice replaces the estimate as actual", async () => {
      await checkRefunds()
      for (const [kind, value] of [
        ["supplier_cost_minor", "300"],
        ["shipping_cost_minor", "250"],
      ])
        expect(
          (
            await enter({
              kind,
              store_id: seed.sales_channel_id,
              order_line_id: nl.line_id,
              value,
              source_note_code: "invoice",
            })
          ).status
        ).toBe(201)
      const [p] = await products(seed.sales_channel_id, "nl")
      const fee = Math.ceil((3085 * 150) / 10000) + 25
      expect(p.contribution_total).toBe(
        String(
          BigInt(
            contribution({
              gross_price: 2590n,
              vat_bp: 2100n,
              net_cost: 600n,
              shipping_cost: 500n,
              fee_bp: 0n,
              fee_fixed: BigInt(fee),
            }).contribution
          ) + 409n
        )
      )
    })

    it("a secret API key can read but cannot add an entry or store a report; reports hold no order or customer ID (test 12)", async () => {
      const read = await products(seed.sales_channel_id, "nl", apiKey)
      expect(read).toHaveLength(1)
      // The real IDs of the seeded orders, not just their prefixes.
      expect(secret.length).toBeGreaterThanOrEqual(10)
      for (const s of [...secret, TEST_EMAIL])
        expect(JSON.stringify(read)).not.toContain(s)
      const d = today()
      const period = {
        store_id: seed.sales_channel_id,
        market: "nl",
        from: d,
        to: d,
      }
      const refused = [
        await enter(
          {
            kind: "refunds_checked_until",
            store_id: seed.sales_channel_id,
            value: d,
          },
          apiKey
        ),
        await post("/reports", period, apiKey),
      ]
      for (const r of refused)
        expect([r.status, r.data.code]).toEqual([403, "forbidden"])

      await checkRefunds()
      const stored = await post("/reports", period)
      expect(stored.status).toBe(201)
      const report = stored.data.report
      expect(report).toMatchObject({
        store_id: seed.sales_channel_id,
        market: "nl",
        rule_version: "measurement-v1",
      })
      expect(report.body.products).toHaveLength(1)
      const text = JSON.stringify(report)
      expect(text).toContain(product_id)
      for (const s of [...secret, TEST_EMAIL, "Teststraat", "ordli_", "cus_"])
        expect(text).not.toContain(s)
      // The API key may read a stored report; it reads the same later.
      const scoped = `/reports/${report.id}?store_id=${seed.sales_channel_id}`
      const again = await get(scoped, apiKey)
      expect(again.data.report).toEqual(report)
      // Contract 12 (AG-015-08c): the store scope is required, and another
      // store's report reads as unknown.
      const unscoped = await get(`/reports/${report.id}`)
      expect([unscoped.status, unscoped.data.code]).toEqual([
        400,
        "store_required",
      ])
      const cross = await get(`/reports/${report.id}?store_id=sc_other`)
      expect([cross.status, cross.data.code]).toEqual([404, "report_not_found"])
      await enter({
        kind: "refund_minor",
        store_id: seed.sales_channel_id,
        order_line_id: nl.line_id,
        value: "100",
      })
      expect((await get(scoped)).data.report).toEqual(report)
      expect(
        (await get(`/reports/mrep_unknown?store_id=${seed.sales_channel_id}`))
          .status
      ).toBe(404)
    })

    it("answers 401 without authentication", async () => {
      const d = today()
      const none = { ...ok, headers: {} }
      const period = {
        store_id: seed.sales_channel_id,
        market: "nl",
        from: d,
        to: d,
      }
      const r = [
        await api.get(
          `${BASE}/products?store_id=${seed.sales_channel_id}&market=nl&from=${d}&to=${d}`,
          none
        ),
        await api.post(
          `${BASE}/entries`,
          {
            kind: "refunds_checked_until",
            store_id: seed.sales_channel_id,
            value: d,
            source_note_code: "stripe_dashboard",
          },
          none
        ),
        await api.post(`${BASE}/reports`, period, none),
        await api.get(`${BASE}/reports/mrep_1`, none),
      ]
      expect(r.map((x) => x.status)).toEqual([401, 401, 401, 401])
    })

    it("validates strictly and changes no price, product status or order", async () => {
      const before = await untouchable()
      const d = today()
      const bad = [
        await get(
          `/products?store_id=${seed.sales_channel_id}&market=nl&from=${d}&to=${d}&email=x`
        ),
        await get(
          `/products?store_id=${seed.sales_channel_id}&market=fr&from=${d}&to=${d}`
        ),
        await post("/reports", {
          store_id: seed.sales_channel_id,
          market: "nl",
          from: d,
          to: d,
          cart_id: "cart_1",
        }),
        await enter({
          kind: "refund_minor",
          store_id: seed.sales_channel_id,
          order_line_id: nl.line_id,
          value: "-5",
        }),
        await enter({
          kind: "refund_minor",
          store_id: seed.sales_channel_id,
          value: "5",
        }),
      ]
      expect(bad.map((r) => r.status)).toEqual([400, 400, 400, 400, 400])
      expect(
        (await get(`/products?store_id=sc_unknown&market=nl&from=${d}&to=${d}`))
          .status
      ).toBe(404)
      await checkRefunds()
      await post("/reports", {
        store_id: seed.sales_channel_id,
        market: "nl",
        from: d,
        to: d,
      })
      await products(seed.sales_channel_id, "nl")
      expect(await untouchable()).toBe(before)
    })
  },
})
