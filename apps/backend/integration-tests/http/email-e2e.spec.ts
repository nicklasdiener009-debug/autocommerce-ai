import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { writeFileSync, mkdirSync } from "node:fs"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  TEST_ENV,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { createLinkedFulfillment } from "./helpers/paid-order"
import { verifyOrderLink } from "../../src/lib/order-link"
import {
  RecordingExceptionPort,
  EXCEPTION_PORT_KEY,
} from "../../src/lib/ops/exception-port"
import { GOVERNANCE_PORT_KEY } from "../../src/lib/ops/governance-port"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch/setup"
import { AC_NOTIFICATIONS_MODULE } from "../../src/modules/notifications"
import {
  memoryOutbox,
  resetOutbox,
  type OutboxMessage,
} from "../../src/modules/notifications/providers/email/memory-outbox"
import {
  ORDER_SHIPPED,
  REFUND_ISSUED,
  RETURN_RECEIVED,
} from "../../src/modules/notifications/templates/customer"
import type { StripeRefundExecutor } from "../../src/modules/stripe-checkout/refund"
import {
  ORDER_PAYMENT_FACTS_KEY,
  REFUND_EXECUTOR_KEY,
  medusaOrderPayments,
} from "../../src/workflows/post-purchase/sources"

/**
 * B168-02: transactional e-mail end to end on real checkouts (NL and DE) with
 * the schedules on and the memory outbox as the sink (dumped to a JSON file
 * for inspection). Confirmation (withdrawal text, signed status link), shipped,
 * return received and refund issued: exactly once under replay, language per
 * market, no PII beyond need, links verify against ORDER_LINK_SECRET.
 * Payments: Stripe FIXTURE server; the refund executor is scripted.
 */
applyTestEnv()
const LINK_SECRET = "b168-order-link-secret-" + "x".repeat(16)
process.env.ORDER_LINK_SECRET = LINK_SECRET
process.env.MAIL_TRANSPORT = "memory"
process.env.ORDER_OPS_SCHEDULE = "on"
process.env.POST_PURCHASE_SCHEDULE = "on"
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "100000"
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
process.env.LEGAL_SELLER_NAME = "Testwinkel BV"
process.env.LEGAL_SELLER_STREET = "Verkoperstraat 9"
process.env.LEGAL_SELLER_POSTAL_CODE = "1000 AA"
process.env.LEGAL_SELLER_CITY = "Teststad"
process.env.LEGAL_SELLER_COUNTRY = "NL"
process.env.LEGAL_SELLER_EMAIL = "legal@seller.example.test"
process.env.LEGAL_SELLER_VAT_ID = "NL000000000B01"
jest.setTimeout(240 * 1000)

const DE_ADDRESS = {
  first_name: "Testa",
  last_name: "Kundin",
  address_1: "Teststraße 1",
  postal_code: "10115",
  city: "Berlin",
  country_code: "de",
  phone: "+4915100000042",
}
const stripe = new StripeFixtureServer()
beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

const executor = {
  async create(req: any) {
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
} as unknown as StripeRefundExecutor

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let storeId = ""
    let keyN = 0
    const ok = { validateStatus: () => true }
    const pk = () => ({ "x-publishable-api-key": seed.publishable_key })
    const get = (p: string, h = {}) =>
      api.get(p, { ...ok, headers: { ...pk(), ...h } })
    const post = (p: string, b: unknown = {}) =>
      api.post(p, b, { ...ok, headers: pk() })
    const adminPost = (p: string, b: unknown) =>
      api.post(`/admin/ac/post-purchase${p}`, b, { ...ok, ...admin })
    const query = () =>
      container.resolve(ContainerRegistrationKeys.QUERY) as any
    const bus = () => container.resolve(Modules.EVENT_BUS) as any
    const mailTo = (template: string, to?: string) =>
      memoryOutbox.filter(
        (m) => m.template === template && (!to || m.to === to)
      )
    const dispatches = async () =>
      (
        container.resolve(AC_NOTIFICATIONS_MODULE) as any
      ).listNotificationDispatches({})
    const settle = async (n = 14) => {
      for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 150))
    }
    const body = (m: OutboxMessage) => `${m.subject}\n${m.text}\n${m.html}`
    const sink: OutboxMessage[] = []

    async function checkout(market: "nl" | "de", email: string) {
      const created = await post("/store/carts", {
        region_id: seed.region_ids[market],
        locale: market === "de" ? "de-DE" : "nl-NL",
      })
      const cartId = created.data.cart.id as string
      const { data: v } = await query().graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku: "DEMO-MUG-STD" },
      })
      await post(`/store/carts/${cartId}/line-items`, {
        variant_id: v[0].id,
        quantity: 2,
      })
      const address = market === "de" ? DE_ADDRESS : NL_ADDRESS
      await post(`/store/carts/${cartId}`, {
        email,
        shipping_address: address,
        billing_address: address,
      })
      const opts = await get(`/store/shipping-options?cart_id=${cartId}`)
      await post(`/store/carts/${cartId}/shipping-methods`, {
        option_id: opts.data.shipping_options[0].id,
      })
      const res = await post(`/store/ac/checkout/${cartId}/start`)
      expect(res.status === 200 ? res.status : JSON.stringify(res.data)).toBe(
        200
      )
      expect({ s: res.status, d: res.data }).toEqual({ s: 200, d: res.data })
      const { data } = await query().graph({
        entity: "cart",
        fields: ["payment_collection.payment_sessions.data"],
        filters: { id: cartId },
      })
      const csId = data[0].payment_collection.payment_sessions[0].data
        .checkout_session_id as string
      // The demo seed has no store profile for store 1 and a profile with no
      // price list would block checkout start; the status link needs the https
      // storefront_url, so the profile is added once the cart is started.
      {
        await (
          container.resolve(STORE_LAUNCH_MODULE) as any
        ).insertStoreProfile({
          sales_channel_id: seed.sales_channel_id,
          publishable_key_id: "apk_email_e2e",
          price_list_id: "pl_email_e2e",
          market: "nl",
          locales: ["nl-NL", "de-DE"],
          storefront_url: "https://shop.example.test",
        })
      }
      const ev = signedEvent(
        "checkout.session.completed",
        stripe.markPaid(csId)
      )
      const r = await api.post(WEBHOOK_PATH, ev.payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": ev.header,
        },
        transformRequest: [(d: unknown) => d],
      })
      expect(r.status).toBe(200)
      const rows = await waitFor(async () => {
        const o = await ordersForCart(container, cartId)
        return o.length ? o : null
      })
      return {
        cartId,
        orderRef: res.data.order_ref as string,
        orderId: rows[0].order_id as string,
        email,
      }
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "email-e2e-admin@example.test" })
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
      storeId = seed.sales_channel_id
      const real = container.resolve(GOVERNANCE_PORT_KEY) as any
      const allowAll = Object.create(real)
      allowAll.authorize = async () => ({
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
        providers: ["pp_system_default", "pp_stripe-checkout_stripe-checkout"],
      })
      container.register(
        ORDER_PAYMENT_FACTS_KEY,
        asValue({
          read: async (id: string) => {
            const f = await medusa.read(id)
            if (!f) return f
            return {
              ...f,
              payments: f.payments.map((p: any) => ({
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
    afterAll(() => {
      mkdirSync("/tmp/ac-email-e2e", { recursive: true })
      writeFileSync(
        "/tmp/ac-email-e2e/outbox.json",
        JSON.stringify(sink, null, 1)
      )
    })

    for (const market of ["nl", "de"] as const) {
      it(`${market}: confirmation, shipped, return received and refund each mail the buyer exactly once, in ${market}`, async () => {
        const email = `e2e-${market}@example.test`
        const o = await checkout(market, email)
        await waitFor(
          async () => mailTo("order-confirmation", email).length > 0
        )
        await bus().emit({ name: "order.placed", data: { id: o.orderId } })
        await settle()
        const conf = mailTo("order-confirmation", email)
        expect(conf).toHaveLength(1)
        const c = conf[0]
        const de = market === "de"
        expect(c.subject).toMatch(
          de ? /Bestätigung deiner Bestellung/ : /Bevestiging van je bestelling/
        )
        // Withdrawal text and the model form, in the market language, plus the seller.
        expect(c.text).toContain(de ? "Widerrufsbelehrung" : "Herroepingsrecht")
        expect(c.text).toContain("Testwinkel BV")
        expect(c.text).not.toContain("[not configured]")
        // Signed status link: https, right locale, verifies for this order_ref only.
        const link =
          /https:\/\/\S+\/order\/([A-Za-z0-9_-]{22})\/link\?k=(l1\.[0-9]+\.[A-Za-z0-9_-]{43})/.exec(
            c.text
          )
        expect(
          link
            ? "link"
            : c.text
                .split("\n")
                .filter((l) => /\/order\/|status|https?:/i.test(l))
                .join(" | ")
        ).toBe("link")
        expect(link![0]).toContain(`/${market}/order/`)
        expect(link![1]).toBe(o.orderRef)
        expect(verifyOrderLink(o.orderRef, link![2], Date.now() / 1000)).toBe(
          true
        )
        expect(
          verifyOrderLink("A".repeat(22), link![2], Date.now() / 1000)
        ).toBe(false)

        // shipped
        const ful = await createLinkedFulfillment(container, o.orderId)
        await bus().emit({ name: "shipment.created", data: { id: ful } })
        await bus().emit({ name: "shipment.created", data: { id: ful } })
        await settle()
        expect(mailTo(ORDER_SHIPPED, email)).toHaveLength(1)

        // return received
        const ret = await adminPost("/returns", {
          store_id: storeId,
          order_id: o.orderId,
          lines: [
            {
              order_line_id: (
                await (container.resolve(Modules.ORDER) as any).retrieveOrder(
                  o.orderId,
                  { relations: ["items"] }
                )
              ).items[0].id,
              quantity: 1,
            },
          ],
          reason_code: "damaged",
          idempotency_key: `k-${++keyN}-${Date.now()}`,
        })
        expect(ret.status).toBe(201)
        const rid = ret.data.return_request.id as string
        for (const to of ["approved", "in_transit", "received"]) {
          const t =
            to === "approved"
              ? await adminPost(`/returns/${rid}/decide`, {
                  store_id: storeId,
                  decision: "authorise",
                  reason_code: "checked",
                })
              : await adminPost(`/returns/${rid}/transition`, {
                  store_id: storeId,
                  to,
                  reason_code: "update",
                  ...(to === "in_transit"
                    ? { supplier_return_ref: "RMA-77" }
                    : {}),
                })
          expect(
            t.status < 300 ? 200 : `${to}: ${JSON.stringify(t.data)}`
          ).toBe(200)
        }
        await settle()
        expect(mailTo(RETURN_RECEIVED, email)).toHaveLength(1)

        // refund
        const rf = await adminPost("/refunds", {
          store_id: storeId,
          order_id: o.orderId,
          amount_minor: 500,
          currency: "eur",
          reason_code: "damaged",
          idempotency_key: `k-${++keyN}-${Date.now()}`,
        })
        expect(rf.status).toBe(201)
        const refundId = rf.data.refund.id as string
        await adminPost(`/refunds/${refundId}/execute`, { store_id: storeId })
        await adminPost(`/refunds/${refundId}/execute`, { store_id: storeId })
        await bus().emit({
          name: "ac.refund.succeeded",
          data: { store_id: storeId, refund_request_id: refundId },
        })
        await settle()
        expect(mailTo(REFUND_ISSUED, email)).toHaveLength(1)

        // Every mail: only to the buyer, own language, and no PII beyond need.
        const all = memoryOutbox.filter((m) => m.to === email)
        expect(all.map((m) => m.template).sort()).toEqual(
          [
            "order-confirmation",
            ORDER_SHIPPED,
            REFUND_ISSUED,
            "return-approved",
            RETURN_RECEIVED,
          ].sort()
        )
        for (const m of all) {
          expect(
            memoryOutbox.filter((x) => x.messageId === m.messageId)
          ).toHaveLength(1)
          // Language per market: the other language's subject words never appear.
          expect(m.subject).not.toMatch(
            de
              ? /bestelling|retour|terugbetaling|verzonden/i
              : /Bestellung|Rücksendung|Erstattung|versandt|Bestätigung/
          )
          expect(body(m)).not.toContain("+4915100000042")
          expect(body(m)).not.toContain("Teststraße 1")
          expect(body(m)).not.toContain("Teststraat")
          expect(body(m)).not.toContain(o.cartId)
          expect(body(m)).not.toContain("sk_test")
          expect(body(m)).not.toContain(LINK_SECRET)
          // The signed link, if any, belongs to this order.
          for (const l of body(m).matchAll(
            /\/order\/([A-Za-z0-9_-]{22})\/link/g
          ))
            expect(l[1]).toBe(o.orderRef)
        }
        const done = (await dispatches()).filter(
          (d: any) =>
            String(d.subject_id).includes(o.orderId) ||
            all.some((m) => m.messageId === d.external_id)
        )
        expect(done.every((d: any) => d.status === "sent")).toBe(true)
        sink.push(...all.map((m) => ({ ...m, to: "<redacted>" })))
      })
    }
  },
})
