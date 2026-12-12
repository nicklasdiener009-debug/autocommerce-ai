import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  TEST_ENV,
  TEST_EMAIL,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import {
  seedDemo,
  STORE2_HANDLES,
  type SeedResult,
} from "../../src/scripts/seed-demo"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch"
import type StoreLaunchModuleService from "../../src/modules/store-launch/service"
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
import { REFUND_EXECUTOR_KEY } from "../../src/workflows/post-purchase/sources"
import type {
  StripeRefundExecutor,
  StripeRefundRequest,
} from "../../src/modules/stripe-checkout/refund"
import type { ProviderOutcome } from "../../src/lib/post-purchase/refunds"

/**
 * Full customer journey for EVERY configured store (B106-07): browse, cart,
 * checkout start, paid webhook, order status, self-service cancel request,
 * self-service return request, admin refund. The stores are read from the
 * database after `seedDemo({ secondStore: true })` (the store_profile rows
 * plus the demo store without a profile), nothing is hard-coded per store.
 *
 * Boundaries: Stripe is the local FIXTURE server with locally signed
 * webhooks, the refund executor and governance are scripted fakes (as in
 * post-purchase.spec.ts), so this proves our code, not Stripe's. There is no
 * invoice route on this branch: the invoice step is asserted as a known gap
 * (see the last test and the B106-07 report).
 */

applyTestEnv()
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "10000"
process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
process.env.SUPPORT_ACK_TRANSPORT = "test"
jest.setTimeout(300 * 1000)

const stripe = new StripeFixtureServer()
beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

type JourneyStore = {
  label: string
  channel: string
  key: string
  market: string
  url: string
}

/** Governance that allows everything (the owner's levels are not under test). */
class AllowGovernance implements GovernancePort {
  async getApproval() {
    return { actor_id: "a", decided_by: "b", decision: "approved" }
  }
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    return {
      decision: "allow",
      policy_version: "journey-v1",
      reservation_id: "res_journey",
      ...(req.approval_id ? { approval_id: req.approval_id } : {}),
    }
  }
  async confirm() {}
  async isPaused() {
    return false
  }
}

class SucceedingExecutor implements StripeRefundExecutor {
  creates: StripeRefundRequest[] = []
  async create(req: StripeRefundRequest): Promise<ProviderOutcome> {
    this.creates.push(req)
    return {
      kind: "refund",
      refund: {
        id: `re_journey_${this.creates.length}`,
        status: "succeeded",
        amount_minor: req.amount_minor,
        currency: req.currency,
      },
    }
  }
  async lookup() {
    return { kind: "absent" } as const
  }
}

/** Address of a market's country (test data). */
const address = (market: string) => ({
  ...NL_ADDRESS,
  country_code: market,
  ...(market === "de"
    ? { postal_code: "10115", city: "Berlin", address_1: "Teststrasse 1" }
    : {}),
})

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let stores: JourneyStore[] = []
    let admin: { headers: Record<string, string> }
    const executor = new SucceedingExecutor()
    const ok = { validateStatus: () => true }
    let ipSeq = 0
    let keyN = 0

    const sf = (key: string) => ({
      ...ok,
      headers: {
        "x-publishable-api-key": key,
        "x-forwarded-for": `203.0.113.${(++ipSeq % 250) + 1}`,
      },
    })
    const get = (key: string, path: string) => api.get(path, sf(key))
    const post = (key: string, path: string, body: unknown = {}) =>
      api.post(path, body, sf(key))
    const adminPost = (path: string, body: unknown) =>
      api.post(`/admin/ac/post-purchase${path}`, body, { ...ok, ...admin })
    const deliver = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })

    /** Browse, cart, checkout start and the paid webhook for one store. */
    async function buy(store: JourneyStore) {
      // Browse: the store's own catalogue, in its own region.
      const region = seed.region_ids[store.market]
      expect(region).toBeTruthy()
      const list = await get(
        store.key,
        `/store/products?limit=50&region_id=${region}&country_code=${store.market}&fields=handle,*variants.calculated_price,+variants.manage_inventory`
      )
      expect(list.status).toBe(200)
      // The demo store has no store_profile: its carts are floor-checked
      // against every store's prices (price-floor.ts), so it sells a product
      // that no profile store lists. Profile stores sell their first product.
      const hasProfile = store.channel !== seed.sales_channel_id
      const variant = list.data.products
        .filter((p: any) => hasProfile || !STORE2_HANDLES.includes(p.handle))
        .flatMap((p: any) => p.variants)
        .find(
          (v: any) =>
            v.manage_inventory && v.calculated_price?.calculated_amount > 0
        )
      expect(variant).toBeDefined()

      const created = await post(store.key, "/store/carts", {
        region_id: region,
      })
      expect(created.status).toBe(200)
      const cartId = created.data.cart.id as string
      const add = await post(store.key, `/store/carts/${cartId}/line-items`, {
        variant_id: variant.id,
        quantity: 1,
      })
      expect(add.status).toBe(200)
      const email = `journey-${store.market}-${++keyN}@example.test`
      const addr = address(store.market)
      const upd = await post(store.key, `/store/carts/${cartId}`, {
        email,
        shipping_address: addr,
        billing_address: addr,
      })
      expect(upd.status).toBe(200)
      const opts = await get(
        store.key,
        `/store/shipping-options?cart_id=${cartId}`
      )
      expect(opts.status).toBe(200)
      expect(opts.data.shipping_options.length).toBeGreaterThan(0)
      const sm = await post(
        store.key,
        `/store/carts/${cartId}/shipping-methods`,
        { option_id: opts.data.shipping_options[0].id }
      )
      expect(sm.status).toBe(200)
      const total = sm.data.cart.total as number

      const started = await post(
        store.key,
        `/store/ac/checkout/${cartId}/start`
      )
      expect([store.label, started.status, started.data?.code]).toEqual([
        store.label,
        200,
        undefined,
      ])
      const session = [...stripe.sessions.values()].find(
        (s) => s.url === started.data.checkout_url
      )
      expect(session).toBeDefined()
      expect(session!.amount_total).toBe(Math.round(total * 100))
      expect(session!.success_url).toContain(`ref=${started.data.order_ref}`)

      const { payload, header } = signedEvent(
        "checkout.session.completed",
        stripe.markPaid(session!.id)
      )
      expect((await deliver(payload, header)).status).toBe(200)
      await waitFor(
        async () => (await ordersForCart(container, cartId)).length > 0
      )
      const [link] = await ordersForCart(container, cartId)
      const { data } = await container
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({
          entity: "order",
          fields: ["id", "display_id", "sales_channel_id", "items.id"],
          filters: { id: link.order_id },
        })
      const order = data[0] as any
      expect(order.sales_channel_id).toBe(store.channel)

      const ref = started.data.order_ref as string
      const token = started.data.access_token as string
      const status = await waitFor(async () => {
        const res = await api.get(`/store/ac/orders/${ref}/status`, {
          ...ok,
          headers: {
            "x-publishable-api-key": store.key,
            "x-ac-order-token": token,
          },
        })
        return res.data?.state === "paid" ? res.data : undefined
      })
      expect(Math.round(status.order.total * 100)).toBe(session!.amount_total)
      return {
        order_id: order.id as string,
        display_id: Number(order.display_id),
        line_id: order.items[0].id as string,
        email,
        ref,
        token,
        total_minor: session!.amount_total as number,
      }
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container, { secondStore: true })
      const keys = container.resolve(Modules.API_KEY)
      const profiles = await container
        .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
        .listStores({} as never)
      stores = [
        {
          label: "demo store",
          channel: seed.sales_channel_id,
          key: seed.publishable_key,
          market: "nl",
          url: process.env.STOREFRONT_URL!,
        },
      ]
      for (const p of profiles as any[]) {
        const [k] = await keys.listApiKeys({ id: [p.publishable_key_id] })
        stores.push({
          label: `store ${p.id}`,
          channel: p.sales_channel_id,
          key: k.token,
          market: p.market,
          url: p.storefront_url,
        })
      }
      container.register(GOVERNANCE_PORT_KEY, asValue(new AllowGovernance()))
      container.register(
        EXCEPTION_PORT_KEY,
        asValue(new RecordingExceptionPort())
      )
      container.register(REFUND_EXECUTOR_KEY, asValue(executor))

      const users = container.resolve(Modules.USER)
      const user = await users.createUsers({ email: "journeys@example.test" })
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: user.id,
              actor_type: "user",
              auth_identity_id: "authid_journey",
              app_metadata: { user_id: user.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
    })

    beforeEach(() => {
      stripe.reset()
    })

    it("reads at least two stores from the configuration, with distinct channels and keys", () => {
      expect(stores.length).toBeGreaterThanOrEqual(2)
      expect(new Set(stores.map((s) => s.channel)).size).toBe(stores.length)
      expect(new Set(stores.map((s) => s.key)).size).toBe(stores.length)
    })

    it("every store: buy, pay, status, return request and a refund of the full amount", async () => {
      for (const store of stores) {
        const o = await buy(store)

        // Self-service return request (order proof: display id + e-mail).
        const ret = await post(
          store.key,
          "/store/ac/self-service/return-request",
          {
            order: { display_id: o.display_id, email: o.email },
            reason_code: "changed_mind",
          }
        )
        expect([store.label, ret.status, ret.data.status]).toEqual([
          store.label,
          202,
          "under_review",
        ])

        // The same proof through ANOTHER store's key finds nothing.
        const other = stores.find((s) => s.channel !== store.channel)!
        const wrong = await post(
          other.key,
          "/store/ac/self-service/return-request",
          {
            order: { display_id: o.display_id, email: o.email },
            reason_code: "changed_mind",
          }
        )
        expect(wrong.status).toBe(404)

        // Admin refund of the full captured amount, executed once.
        const refund = await adminPost("/refunds", {
          store_id: store.channel,
          order_id: o.order_id,
          amount_minor: o.total_minor,
          currency: "eur",
          reason_code: "damaged",
          idempotency_key: `journey-${store.channel}-${o.order_id}`,
        })
        expect([store.label, refund.status]).toEqual([store.label, 201])
        const ex = await adminPost(
          `/refunds/${refund.data.refund.id}/execute`,
          {
            store_id: store.channel,
          }
        )
        expect([store.label, ex.status, ex.data.outcome]).toEqual([
          store.label,
          200,
          "succeeded",
        ])
        expect(executor.creates[executor.creates.length - 1].amount_minor).toBe(
          o.total_minor
        )
        // Nothing more can be refunded.
        const over = await adminPost("/refunds", {
          store_id: store.channel,
          order_id: o.order_id,
          amount_minor: 1,
          currency: "eur",
          reason_code: "damaged",
          idempotency_key: `journey-over-${store.channel}-${o.order_id}`,
        })
        expect(over.status).toBe(409)
      }
    })

    it("every store: a paid order can be cancel-requested by token proof and still shows paid until an admin decides", async () => {
      for (const store of stores) {
        const o = await buy(store)
        const c = await post(
          store.key,
          "/store/ac/self-service/cancel-request",
          {
            order: {
              display_id: o.display_id,
              email: o.email,
              order_ref: o.ref,
              token: o.token,
            },
            reason: "changed_mind",
          }
        )
        expect([store.label, c.status, c.data.status]).toEqual([
          store.label,
          202,
          "cancellation_requested",
        ])
        const status = await api.get(`/store/ac/orders/${o.ref}/status`, {
          ...ok,
          headers: {
            "x-publishable-api-key": store.key,
            "x-ac-order-token": o.token,
          },
        })
        expect(status.status).toBe(200)
        expect(status.data.state).toBe("paid")
      }
    })

    it("KNOWN GAP: no invoice route exists on this branch (VAT invoices AG-009-10 are not merged)", async () => {
      for (const store of stores) {
        const o = await buy(store)
        for (const path of [
          `/store/ac/orders/${o.ref}/invoice`,
          `/store/ac/self-service/invoice`,
        ]) {
          const res = await api.get(path, {
            ...ok,
            headers: {
              "x-publishable-api-key": store.key,
              "x-ac-order-token": o.token,
            },
          })
          // Flip this to a real invoice assertion when the route lands.
          expect([404, 405]).toContain(res.status)
        }
      }
    })
  },
})
