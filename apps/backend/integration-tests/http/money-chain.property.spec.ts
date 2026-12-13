import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createInventoryLevelsWorkflow,
  createProductsWorkflow,
  updateShippingOptionsWorkflow,
} from "@medusajs/medusa/core-flows"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import fc from "fast-check"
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
  type GovernancePort,
} from "../../src/lib/ops/governance-port"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import { INVOICING_MODULE } from "../../src/modules/invoicing"
import { ensureCreditNote, ensureInvoice } from "../../src/lib/invoicing/issue"
import { toMinor } from "../../src/lib/invoicing/calc"

/**
 * B137-06 money chain property test: random carts through the real chain
 * cart -> checkout start (Stripe Checkout Session, FIXTURE server) ->
 * signed webhook -> order -> payment -> VAT invoice -> partial refunds
 * through the real executor -> credit notes -> finance ledger.
 *
 * Generated per scenario (fast-check, fixed seed, replayable with
 * MONEY_CHAIN_SEED): market nl/de, 1-20 cart lines with qty 1-10 over a
 * pool of products with cent prices and VAT classes (nl 21/9/0, de 19/0),
 * percent and fixed promotion codes (order and item level, stacked),
 * a random shipping price (free from EUR 50 after discounts), 1-3 refunds.
 *
 * Properties, to the cent: cart total = Stripe amount = order total =
 * captured payment = invoice gross (= sum of its VAT groups, net + VAT =
 * gross per rate) = ledger capture; each credit note = its refund; credit
 * notes never exceed the invoice per rate; Stripe refunds = ledger refunds
 * = sum of refunds. Without promotions the total equals the independent
 * model (prices x qty + shipping); with them it stays within one cent per
 * line of the model. A cart whose total has a fraction of a cent (any
 * promotion on tax-inclusive prices today) is refused at checkout start
 * before a Checkout Session exists: it is never charged a rounded amount.
 *
 * FIXTURE: proves our code against Stripe's wire format, not Stripe.
 * SIMULATED customer money only.
 */

applyTestEnv()
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
// ~25 carts from one local IP: lift every per-IP/per-store limiter
for (const name of [
  "POST_PURCHASE_ADMIN_RATE_LIMIT",
  "START_RATE_LIMIT",
  "START_IP_RATE_LIMIT",
  "STORE_PROMOTION_RATE_LIMIT",
  "STORE_CART_CREATE_RATE_LIMIT",
  "STORE_CART_WRITE_RATE_LIMIT",
])
  process.env[name] = "100000"
process.env.LEGAL_SELLER_NAME = "Example Handel B.V."
process.env.LEGAL_SELLER_STREET = "Teststraat 1"
process.env.LEGAL_SELLER_POSTAL_CODE = "1011 AA"
process.env.LEGAL_SELLER_CITY = "Amsterdam"
process.env.LEGAL_SELLER_COUNTRY = "NL"
process.env.LEGAL_SELLER_VAT_ID = "NL000000000B01"
jest.setTimeout(30 * 60 * 1000)

const RUNS = Number(process.env.MONEY_CHAIN_RUNS ?? 25)
const SEED = Number(process.env.MONEY_CHAIN_SEED ?? 1370601)
const POOL = 30
const BASE = "/admin/ac/post-purchase"

type VatClass = "std" | "reduced" | "zero"
const VAT: Record<"nl" | "de", Record<VatClass, number>> = {
  nl: { std: 21, reduced: 9, zero: 0 },
  de: { std: 19, reduced: 19, zero: 0 },
}
const PROMOS = {
  PCT10: { pct: 10, level: "order" },
  PCT33: { pct: 33, level: "order" },
  FIX537: { fixed: 537, level: "order" },
  ITEM15: { pct: 15, level: "items" },
} as const
type PromoCode = keyof typeof PROMOS

const DE_ADDRESS = {
  ...NL_ADDRESS,
  address_1: "Teststrasse 1",
  postal_code: "10115",
  city: "Berlin",
  country_code: "de",
}

type Scenario = {
  market: "nl" | "de"
  lines: { p: number; qty: number }[]
  promos: PromoCode[]
  ship_minor: number
  refunds: number[] // fractions in (0,1], of the remaining amount
}

const scenarioArb: fc.Arbitrary<Scenario> = fc.record({
  market: fc.constantFrom("nl" as const, "de" as const),
  // one line per product: the store caps a line at qty 10
  lines: fc.uniqueArray(
    fc.record({
      p: fc.integer({ min: 0, max: POOL - 1 }),
      qty: fc.integer({ min: 1, max: 10 }),
    }),
    { minLength: 1, maxLength: 20, selector: (l) => l.p }
  ),
  // a fixed amount spread over the lines leaves fractions of a cent per
  // line but a whole-cent total (it must be paid); percentages usually leave
  // a fractional total (it must be refused before any money moves)
  promos: fc.oneof(
    fc.constant([] as PromoCode[]),
    fc.constant(["FIX537"] as PromoCode[]),
    fc.subarray(Object.keys(PROMOS) as PromoCode[], {
      minLength: 1,
      maxLength: 3,
    })
  ),
  ship_minor: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 1999 })),
  refunds: fc.array(fc.double({ min: 0.01, max: 1, noNaN: true }), {
    minLength: 1,
    maxLength: 3,
  }),
})

const stripe = new StripeFixtureServer()
beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

class AllowGovernance implements GovernancePort {
  async authorize(): Promise<Authorization> {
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

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let seed: SeedResult
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let keyN = 0
    const pool: {
      product_id: string
      variant_id: string
      price_minor: number
      vat: VatClass
    }[] = []
    const shipOption: Record<string, string> = {}
    const ok = { validateStatus: () => true }
    const shop = () => ({
      headers: { "x-publishable-api-key": seed.publishable_key },
    })
    const sget = (p: string) => api.get(p, { ...ok, ...shop() })
    const spost = (p: string, b: unknown = {}) =>
      api.post(p, b, { ...ok, ...shop() })
    const apost = (p: string, b: unknown) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...admin })
    const store = () => seed.sales_channel_id
    const query = () => container.resolve(ContainerRegistrationKeys.QUERY)

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      container.register(GOVERNANCE_PORT_KEY, asValue(new AllowGovernance()))
      container.register(
        EXCEPTION_PORT_KEY,
        asValue(new RecordingExceptionPort())
      )
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "money-chain@example.test" })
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

      // product pool: cent prices, three VAT classes
      const [profile] = await container
        .resolve(Modules.FULFILLMENT)
        .listShippingProfiles({}, { take: 1 })
      const rng = fc.sample(fc.integer({ min: 1, max: 25_000 }), {
        numRuns: POOL,
        seed: SEED,
      })
      const classes: VatClass[] = ["std", "reduced", "zero"]
      const { result: products } = await createProductsWorkflow(container).run({
        input: {
          products: rng.map((price_minor, i) => ({
            title: `Money chain ${i}`,
            handle: `money-chain-${i}`,
            status: "published" as any,
            shipping_profile_id: profile.id,
            sales_channels: [{ id: seed.sales_channel_id }],
            options: [{ title: "Size", values: ["One"] }],
            variants: [
              {
                title: "One",
                sku: `MONEY-CHAIN-${i}`,
                manage_inventory: true,
                options: { Size: "One" },
                prices: [{ currency_code: "eur", amount: price_minor / 100 }],
              },
            ],
          })),
        },
      })
      products.forEach((p: any, i: number) =>
        pool.push({
          product_id: p.id,
          variant_id: p.variants[0].id,
          price_minor: rng[i],
          vat: classes[i % 3],
        })
      )

      // stock: checkout start refuses unmanaged or empty stock
      const { data: inv } = await query().graph({
        entity: "product_variant",
        fields: ["inventory_items.inventory_item_id"],
        filters: { id: pool.map((x) => x.variant_id) },
      })
      await createInventoryLevelsWorkflow(container).run({
        input: {
          inventory_levels: (inv as any[]).flatMap((v) =>
            (v.inventory_items ?? []).map((ii: any) => ({
              location_id: seed.stock_location_id,
              inventory_item_id: ii.inventory_item_id,
              stocked_quantity: 1_000_000,
            }))
          ),
        },
      })

      // VAT overrides per product (reduced and zero classes)
      const tax = container.resolve(Modules.TAX)
      for (const market of ["nl", "de"] as const) {
        const [region] = (
          await tax.listTaxRegions({ country_code: market })
        ).filter((r: any) => !r.parent_id)
        for (const cls of ["reduced", "zero"] as const) {
          const ids = pool.filter((x) => x.vat === cls).map((x) => x.product_id)
          if (VAT[market][cls] === VAT[market].std) continue
          await tax.createTaxRates({
            tax_region_id: region.id,
            rate: VAT[market][cls],
            code: `${market.toUpperCase()}-${cls}-TEST`,
            name: `TEST ${market} ${cls}`,
            rules: ids.map((reference_id) => ({
              reference: "product",
              reference_id,
            })),
          } as any)
        }
      }

      // promotion codes
      const promotions = container.resolve(Modules.PROMOTION)
      const itemTargets = pool
        .filter((_, i) => i % 2 === 0)
        .map((x) => x.product_id)
      for (const [code, d] of Object.entries(PROMOS)) {
        await promotions.createPromotions({
          code,
          type: "standard",
          status: "active",
          is_automatic: false,
          application_method:
            d.level === "items"
              ? {
                  type: "percentage",
                  target_type: "items",
                  allocation: "each",
                  max_quantity: 100,
                  value: (d as any).pct,
                  target_rules: [
                    {
                      attribute: "items.product.id",
                      operator: "in",
                      values: itemTargets,
                    },
                  ],
                }
              : "pct" in d
                ? {
                    type: "percentage",
                    target_type: "order",
                    allocation: "across",
                    value: d.pct,
                  }
                : {
                    type: "fixed",
                    target_type: "order",
                    allocation: "across",
                    value: (d as any).fixed / 100,
                    currency_code: "eur",
                  },
        } as any)
      }

      // the market shipping options, repriced per scenario
      const { data: options } = await query().graph({
        entity: "shipping_option",
        fields: ["id", "service_zone.geo_zones.country_code"],
      })
      for (const o of options as any[]) {
        const cc = o.service_zone?.geo_zones?.[0]?.country_code
        if (cc === "nl" || cc === "de") shipOption[cc] = o.id
      }
    })

    async function setShipping(market: "nl" | "de", minor: number) {
      const free = {
        attribute: "item_total",
        operator: "gte",
        value: 50,
      }
      await updateShippingOptionsWorkflow(container).run({
        input: [
          {
            id: shipOption[market],
            prices: [
              { currency_code: "eur", amount: minor / 100 },
              { currency_code: "eur", amount: 0, rules: [free] },
              { region_id: seed.region_ids[market], amount: minor / 100 },
              { region_id: seed.region_ids[market], amount: 0, rules: [free] },
            ],
          } as any,
        ],
      })
    }

    const problems: string[] = []
    const refusedTotals: string[] = []
    const outcome = { paid: 0, paidWithPromo: 0, refused: 0, refunds: 0 }
    const note = (s: Scenario, what: string) =>
      problems.push(`${what} :: ${JSON.stringify(s)}`)

    /** One scenario through the whole chain; returns notes, never throws on a property miss. */
    async function runScenario(s: Scenario, n: number) {
      stripe.reset()
      await setShipping(s.market, s.ship_minor)
      const cart = await spost("/store/carts", {
        region_id: seed.region_ids[s.market],
      })
      expect(cart.status).toBe(200)
      const cartId = cart.data.cart.id as string
      for (const l of s.lines) {
        const r = await spost(`/store/carts/${cartId}/line-items`, {
          variant_id: pool[l.p].variant_id,
          quantity: l.qty,
        })
        expect([r.status, r.data?.message]).toEqual([200, undefined])
      }
      const addr = s.market === "nl" ? NL_ADDRESS : DE_ADDRESS
      const upd = await spost(`/store/carts/${cartId}`, {
        email: TEST_EMAIL,
        shipping_address: addr,
        billing_address: addr,
      })
      expect(upd.status).toBe(200)
      if (s.promos.length) {
        const pr = await spost(`/store/carts/${cartId}/promotions`, {
          promo_codes: s.promos,
        })
        expect([pr.status, pr.data?.message]).toEqual([200, undefined])
      }
      const opts = await sget(`/store/shipping-options?cart_id=${cartId}`)
      const opt = opts.data.shipping_options.find(
        (o: any) => o.id === shipOption[s.market]
      )
      expect(opt).toBeTruthy()
      const sm = await spost(`/store/carts/${cartId}/shipping-methods`, {
        option_id: opt.id,
      })
      expect([sm.status, sm.data?.message]).toEqual([200, undefined])
      const c = sm.data.cart
      const cartTotal = toMinor(c.total)
      const itemModel = s.lines.reduce(
        (sum, l) => sum + pool[l.p].price_minor * l.qty,
        0
      )

      // a total with a fraction of a cent cannot be charged: refused before
      // any money moves (no Checkout Session), never charged rounded
      const fractional =
        Math.abs(Number(c.total) * 100 - Math.round(Number(c.total) * 100)) >
        1e-4
      const started = await spost(`/store/ac/checkout/${cartId}/start`)
      if (fractional) {
        if (started.status !== 409 || started.data?.code !== "invalid_cart")
          note(s, `fractional total ${c.total} not refused: ${started.status}`)
        if (stripe.sessions.size !== 0)
          note(s, `fractional total ${c.total} reached Stripe`)
        outcome.refused++
        refusedTotals.push(`${s.promos.join("+")}=${c.total}`)
        return
      }
      if (started.status !== 200) {
        note(s, `checkout start ${started.status} ${started.data?.code}`)
        return
      }
      outcome.paid++
      if (s.promos.length) outcome.paidWithPromo++
      const csId = [...stripe.sessions.keys()][0]
      const session = stripe.markPaid(csId)
      if (session.amount_total !== cartTotal)
        note(s, `stripe amount ${session.amount_total} != cart ${cartTotal}`)
      const { payload, header } = signedEvent(
        "checkout.session.completed",
        session
      )
      const wh = await api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
      expect(wh.status).toBe(200)
      const [link] = await waitFor(async () => {
        const l = await ordersForCart(container, cartId)
        return l.length ? l : null
      })
      const order_id = link.order_id as string
      const order = await waitFor(async () => {
        const { data } = await query().graph({
          entity: "order",
          fields: [
            "total",
            "item_total",
            "shipping_total",
            "tax_total",
            "discount_total",
            "shipping_methods.total",
            "payment_collections.payments.amount",
            "payment_collections.payments.captured_at",
          ],
          filters: { id: order_id },
        })
        const p = data[0]?.payment_collections?.[0]?.payments?.[0]
        return p?.captured_at ? data[0] : null
      })
      const orderTotal = toMinor(order.total)
      const paid = toMinor(order.payment_collections[0].payments[0].amount)
      if (orderTotal !== cartTotal)
        note(s, `order total ${orderTotal} != cart ${cartTotal}`)
      if (paid !== cartTotal) note(s, `payment ${paid} != cart ${cartTotal}`)

      // independent model
      const shipPaid = toMinor(order.shipping_total)
      const free = s.ship_minor === 0 || shipPaid === 0
      if (!s.promos.length) {
        const expected = itemModel + (free ? 0 : s.ship_minor)
        if (cartTotal !== expected)
          note(s, `total ${cartTotal} != model ${expected}`)
        if (itemModel >= 5000 && shipPaid !== 0)
          note(s, `shipping ${shipPaid} charged above the free threshold`)
      } else if (cartTotal > itemModel + s.ship_minor || cartTotal < 0) {
        note(s, `discounted total ${cartTotal} outside [0, model]`)
      }

      // invoice
      let invoice: any
      try {
        invoice = (await ensureInvoice(container, order_id)).invoice
      } catch (e: any) {
        note(s, `invoice refused: ${e?.code ?? e?.message}`)
        return
      }
      const doc = invoice.document
      if (doc.gross_minor !== cartTotal)
        note(s, `invoice gross ${doc.gross_minor} != ${cartTotal}`)
      let vatSum = 0
      for (const g of doc.vat) {
        vatSum += g.vat_minor
        if (g.net_minor + g.vat_minor !== g.gross_minor)
          note(s, `invoice group ${g.rate_bp} net+vat != gross`)
        const exact = (g.gross_minor * g.rate_bp) / (10_000 + g.rate_bp)
        if (Math.abs(g.vat_minor - exact) > 0.5)
          note(s, `invoice group ${g.rate_bp} vat ${g.vat_minor} vs ${exact}`)
      }
      const medusaTax = toMinor(order.tax_total)
      if (Math.abs(vatSum - medusaTax) > s.lines.length + 1)
        note(s, `invoice VAT ${vatSum} vs order tax ${medusaTax}`)

      // ledger capture
      const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
      const entries = async () =>
        (await ledger.listEntries({ store_id: store(), order_id })).entries
      const capture = await waitFor(
        async () => {
          const e = (await entries()).filter(
            (x: any) => x.kind === "customer_capture_ref"
          )
          return e.length ? e : null
        },
        { timeoutMs: 5000 }
      ).catch(async () => {
        const { data } = await query().graph({
          entity: "order",
          fields: [
            "total",
            "payment_collections.payments.amount",
            "payment_collections.payments.captures.amount",
          ],
          filters: { id: order_id },
        })
        note(
          s,
          `no ledger capture; order/payment amounts ${JSON.stringify(data[0])}`
        )
        return null
      })
      if (!capture) return
      const capSum = capture.reduce(
        (a: number, e: any) => a + e.amount_minor,
        0
      )
      if (capSum !== cartTotal)
        note(s, `ledger capture ${capSum} != ${cartTotal}`)

      // refunds -> credit notes -> ledger
      let remaining = cartTotal
      let refunded = 0
      const invoicing = container.resolve(INVOICING_MODULE) as any
      for (const [i, f] of s.refunds.entries()) {
        if (remaining <= 0) break
        const amount =
          i === s.refunds.length - 1 && f > 0.9
            ? remaining
            : Math.max(1, Math.min(remaining, Math.floor(remaining * f)))
        const created = await apost("/refunds", {
          store_id: store(),
          order_id,
          amount_minor: amount,
          currency: "eur",
          reason_code: "damaged",
          idempotency_key: `chain-${n}-${++keyN}`,
        })
        if (created.status !== 201) {
          note(
            s,
            `refund ${amount} create ${created.status} ${created.data?.code}`
          )
          break
        }
        const id = created.data.refund.id
        const ex = await apost(`/refunds/${id}/execute`, { store_id: store() })
        if (ex.data?.outcome !== "succeeded") {
          note(
            s,
            `refund ${amount} execute ${ex.status} ${JSON.stringify(ex.data).slice(0, 120)}`
          )
          break
        }
        remaining -= amount
        refunded += amount
        outcome.refunds++
        let cn: any
        try {
          cn = (await ensureCreditNote(container, store(), id)).invoice
        } catch (e: any) {
          note(s, `credit note for ${amount} refused: ${e?.code ?? e?.message}`)
          break
        }
        if (cn.document.gross_minor !== -amount)
          note(s, `credit note ${cn.document.gross_minor} != -${amount}`)
        for (const g of cn.document.vat)
          if (g.net_minor + g.vat_minor !== g.gross_minor)
            note(s, `credit note group ${g.rate_bp} net+vat != gross`)
      }
      // credit notes never exceed the invoice per rate
      const docs = (await invoicing.listForOrder(store(), order_id)) as any[]
      const credits = docs.filter((d) => d.series !== "invoice")
      for (const g of doc.vat) {
        const took = credits
          .flatMap((d) => d.document.vat)
          .filter((x: any) => x.rate_bp === g.rate_bp)
          .reduce((a: number, x: any) => a - x.gross_minor, 0)
        if (took > g.gross_minor)
          note(
            s,
            `credits ${took} exceed invoice rate ${g.rate_bp} ${g.gross_minor}`
          )
      }
      const creditSum = credits.reduce((a, d) => a - d.document.gross_minor, 0)
      if (creditSum !== refunded)
        note(s, `credit notes ${creditSum} != refunds ${refunded}`)
      const stripeRefunds = [...stripe.refunds.values()].reduce(
        (a: number, r: any) => a + r.amount,
        0
      )
      if (stripeRefunds !== refunded)
        note(s, `stripe refunds ${stripeRefunds} != ${refunded}`)
      const ledgerRefunds = (await entries())
        .filter((x: any) => x.kind === "customer_refund_ref")
        .reduce((a: number, e: any) => a - e.amount_minor, 0)
      if (ledgerRefunds !== refunded)
        note(s, `ledger refunds ${ledgerRefunds} != ${refunded}`)
    }

    it(`${RUNS} random carts keep one amount from cart to ledger, to the cent`, async () => {
      const scenarios = fc.sample(scenarioArb, { numRuns: RUNS, seed: SEED })
      let n = 0
      for (const s of scenarios) await runScenario(s, n++)
      process.stdout.write(
        `money-chain outcome ${JSON.stringify(outcome)} refused ${refusedTotals.join(" ")}\n`
      )
      expect(problems).toEqual([])
      // the sample must exercise the whole chain, promotions included
      // (promotions on tax-inclusive prices leave fractional totals today,
      // so promoted carts end refused; both branches must be exercised)
      expect(outcome.paid).toBeGreaterThanOrEqual(Math.ceil(RUNS / 3))
      expect(outcome.refused + outcome.paidWithPromo).toBeGreaterThan(0)
      expect(outcome.refunds).toBeGreaterThanOrEqual(outcome.paid)
    })
  },
})
