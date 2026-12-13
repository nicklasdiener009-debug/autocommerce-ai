import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  bindMarginFloorFixture,
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  TEST_EMAIL,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import ownerDigest from "../../src/jobs/owner-digest"
import { GOVERNANCE_MODULE } from "../../src/modules/governance"
import { OPS_EXCEPTION_MODULE } from "../../src/modules/ops-exception"
import { SUPPORT_MODULE } from "../../src/modules/support"
import {
  memoryOutbox,
  resetOutbox,
} from "../../src/modules/notifications/providers/email/memory-outbox"

/**
 * AG-015-32: the weekly owner digest job against a real database with a real
 * paid order (FIXTURE Stripe, signed webhook), an open exception, an
 * escalated support case and an active pause. The mail lands in the mock
 * outbox (the in-process mail catcher of test mode); a second run the same
 * week sends nothing more.
 */
applyTestEnv()
process.env.MAIL_TRANSPORT = "memory"
jest.setTimeout(240 * 1000)

const SKU = "DEMO-MUG-STD"
const stripe = new StripeFixtureServer()
beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

/** The Monday after today (UTC), 06:00: the digest then covers the week that holds today. */
function nextMonday(): Date {
  const t = new Date()
  const days = (8 - t.getUTCDay()) % 7 || 7
  return new Date(
    Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + days, 6)
  )
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let variant_id = ""
    const ok = { validateStatus: () => true }
    const query = () =>
      container.resolve(ContainerRegistrationKeys.QUERY) as any
    const store = (channel: string) => ({
      ...ok,
      headers: { "x-publishable-api-key": seed.publishable_key },
    })
    const env = {
      OWNER_DIGEST_SCHEDULE: "on",
      OWNER_DIGEST_EMAIL: "owner@example.com",
    }
    const digestMail = () =>
      memoryOutbox.filter((m) => m.template === "owner-digest")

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
      const address = NL_ADDRESS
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
      return { cart_id: cartId, order_id, line_id: order.items[0].id as string }
    }

    beforeAll(async () => {
      container = getContainer()
      // B140-08: carts outside the stores keep the margin floor too.
      bindMarginFloorFixture(container)
      seed = await seedDemo(container)
      const { data: v } = await query().graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku: SKU },
      })
      variant_id = v[0].id
      // The order first: a store profile switches on the store price guard.
      await placeOrder("nl", seed.sales_channel_id, 1)
      await container
        .resolve(ContainerRegistrationKeys.PG_CONNECTION)("store_profile")
        .insert({
          id: "acstore_digest",
          sales_channel_id: seed.sales_channel_id,
          publishable_key_id: "apk_digest",
          price_list_id: "plist_digest",
          market: "nl",
          currency: "eur",
          locales: JSON.stringify(["nl-NL"]),
          storefront_url: "https://digest.example.test",
        })
      await container.resolve<any>(OPS_EXCEPTION_MODULE).open({
        kind: "tracking_missing",
        severity: "high",
        store_id: "acstore_digest",
        subject_type: "shipment",
        subject_id: "shp_digest",
        reason_code: "no_tracking",
        evidence: {},
        responsible_role: "operations",
        recommended_action: "ask_supplier",
        retry_eligible: false,
        approval_required: false,
        dedupe_key: "digest:a",
      })
      const support = container.resolve<any>(SUPPORT_MODULE)
      const c = await support.createCase(
        "acstore_digest",
        { language: "en", channel: "email", market: "nl", body: "Digest case" },
        { type: "system", id: "spec" }
      )
      await support.escalateCase("acstore_digest", c.id, ["complaint"], {
        type: "system",
        id: "spec",
      })
      await container
        .resolve<any>(GOVERNANCE_MODULE)
        .setPause(
          { scope: "advertising", reason: "digest_test" },
          { type: "admin", id: "user_digest_test" }
        )
      resetOutbox()
    })

    beforeEach(() => stripe.reset())

    it("does nothing while the schedule is off", async () => {
      await ownerDigest(
        container,
        { OWNER_DIGEST_EMAIL: env.OWNER_DIGEST_EMAIL },
        nextMonday()
      )
      expect(digestMail()).toHaveLength(0)
    })

    it("mails the digest once per week with the seeded business data", async () => {
      await ownerDigest(container, env, nextMonday())
      expect(digestMail()).toHaveLength(1)
      const m = digestMail()[0]
      expect(m.to).toBe("owner@example.com")
      expect(m.text).toContain("Store acstore_digest")
      expect(m.text).toContain("nl: revenue EUR 25.90")
      expect(m.text).toContain("paid orders 1")
      expect(m.text).toContain("Open ops exceptions: 1 (high or critical: 1)")
      expect(m.text).toContain("1 escalated")
      expect(m.text).toContain("advertising")
      await ownerDigest(container, env, nextMonday())
      expect(digestMail()).toHaveLength(1)
    })

    it("two workers at once send one mail (lock plus idempotency key)", async () => {
      resetOutbox()
      // A new week key: pretend the job runs a week later (no data needed).
      const later = new Date(nextMonday().getTime() + 7 * 24 * 3600 * 1000)
      await Promise.all([
        ownerDigest(container, env, later),
        ownerDigest(container, env, later),
        ownerDigest(container, env, later),
      ])
      expect(digestMail()).toHaveLength(1)
    })
  },
})
