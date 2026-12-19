import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"

/**
 * B171-04: paid-to-order latency. Carts are prepared up front, then paid
 * webhooks are delivered at a steady rate (LATENCY_PAID_PER_MIN, default 30)
 * for LATENCY_MINUTES (default 2). Latency = delivery of the signed paid
 * webhook until the order exists. Fails when p95 exceeds LATENCY_P95_MS
 * (default 60000). The test runner is one process in "shared" worker mode;
 * the production split (server + worker) is described in
 * docs/operations/worker-topology.md. Report: LATENCY_REPORT=<file>.
 */

applyTestEnv()
const PER_MIN = Number(process.env.LATENCY_PAID_PER_MIN || 30)
const MINUTES = Number(process.env.LATENCY_MINUTES || 2)
const P95_MS = Number(process.env.LATENCY_P95_MS || 60_000)
jest.setTimeout((MINUTES + 8) * 60 * 1000)

const stripe = new StripeFixtureServer()
const SKU = "DEMO-MUG-STD"

beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let seed: SeedResult
    let container: MedusaContainer
    const ok = { validateStatus: () => true }
    const headers = () => ({ "x-publishable-api-key": seed.publishable_key })
    const post = (path: string, body: unknown = {}) =>
      api.post(path, body, { ...ok, headers: headers() })
    const query = () => container.resolve(ContainerRegistrationKeys.QUERY)

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const inv = container.resolve("inventory") as any
      const { data } = await query().graph({
        entity: "product_variant",
        fields: ["inventory_items.inventory_item_id"],
        filters: { sku: SKU },
      })
      await inv.updateInventoryLevels([
        {
          inventory_item_id: (data[0] as any).inventory_items[0]
            .inventory_item_id,
          location_id: seed.stock_location_id,
          stocked_quantity: 100_000,
        },
      ])
    })

    async function paidCart(n: number) {
      const { data: v } = await query().graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku: SKU },
      })
      const c = await post("/store/carts", { region_id: seed.region_ids.nl })
      const cartId = c.data.cart.id as string
      await post(`/store/carts/${cartId}/line-items`, {
        variant_id: (v[0] as any).id,
        quantity: 1,
      })
      await post(`/store/carts/${cartId}`, {
        email: `latency.${n}@example.com`,
        shipping_address: NL_ADDRESS,
        billing_address: NL_ADDRESS,
      })
      const opts = await api.get(`/store/shipping-options?cart_id=${cartId}`, {
        ...ok,
        headers: headers(),
      })
      await post(`/store/carts/${cartId}/shipping-methods`, {
        option_id: opts.data.shipping_options[0].id,
      })
      const st = await post(`/store/ac/checkout/${cartId}/start`)
      expect(st.status).toBe(200)
      const { data } = await query().graph({
        entity: "cart",
        fields: ["payment_collection.payment_sessions.data"],
        filters: { id: cartId },
      })
      const csId = (data[0] as any).payment_collection.payment_sessions[0].data
        .checkout_session_id as string
      return { cartId, csId }
    }

    it(`p95 paid-to-order under ${P95_MS} ms at ${PER_MIN} paid per minute`, async () => {
      const total = PER_MIN * MINUTES
      const carts: { cartId: string; csId: string }[] = []
      // Prepare in small parallel groups so setup stays short.
      for (let i = 0; i < total; i += 5) {
        const group = await Promise.all(
          Array.from({ length: Math.min(5, total - i) }, (_, k) =>
            paidCart(i + k)
          )
        )
        carts.push(...group)
      }

      const paidAt = new Map<string, number>()
      const orderAt = new Map<string, number>()
      const gap = 60_000 / PER_MIN
      const t0 = Date.now()
      const watcher = (async () => {
        const stop = t0 + MINUTES * 60_000 + 5 * 60_000
        while (orderAt.size < total && Date.now() < stop) {
          for (const [cartId] of paidAt) {
            if (orderAt.has(cartId)) continue
            if ((await ordersForCart(container, cartId)).length)
              orderAt.set(cartId, Date.now())
          }
          await sleep(500)
        }
      })()
      for (let i = 0; i < total; i++) {
        const wait = t0 + i * gap - Date.now()
        if (wait > 0) await sleep(wait)
        const ev = signedEvent(
          "checkout.session.completed",
          stripe.markPaid(carts[i].csId)
        )
        paidAt.set(carts[i].cartId, Date.now())
        const res = await api.post(WEBHOOK_PATH, ev.payload, {
          ...ok,
          headers: {
            "content-type": "application/json",
            "stripe-signature": ev.header,
          },
          transformRequest: [(d: unknown) => d],
        })
        expect(res.status).toBe(200)
      }
      await watcher

      const lat = [...paidAt]
        .map(([c, t]) => (orderAt.get(c) ?? Date.now()) - t)
        .sort((a, b) => a - b)
      const pct = (p: number) =>
        lat[Math.min(lat.length - 1, Math.ceil(p * lat.length) - 1)]
      const summary = {
        paid: total,
        orders: orderAt.size,
        per_min: PER_MIN,
        p50_ms: pct(0.5),
        p95_ms: pct(0.95),
        max_ms: lat[lat.length - 1],
        worker_mode: process.env.MEDUSA_WORKER_MODE || "shared",
        event_bus_concurrency: process.env.EVENT_BUS_CONCURRENCY || "default",
      }
      console.log("LATENCY", JSON.stringify(summary))
      if (process.env.LATENCY_REPORT)
        require("fs").writeFileSync(
          process.env.LATENCY_REPORT,
          JSON.stringify(summary, null, 2)
        )
      expect(orderAt.size).toBe(total)
      expect(summary.p95_ms).toBeLessThan(P95_MS)
    })
  },
})
