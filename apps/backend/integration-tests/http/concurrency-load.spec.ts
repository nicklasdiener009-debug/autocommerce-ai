import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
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
  TEST_EMAIL,
  TEST_ENV,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { detectUnreconciledPayments } from "../../src/modules/notifications/detection"
import { SUPPLIER_OFFER_MODULE } from "../../src/modules/supplier-offer"
import { supplierSourceId } from "../../src/lib/supplier/source-id"

/**
 * AG-015-12: concurrency and load checks on the money and stock paths.
 * Real Postgres, Redis locking and the real HTTP server; Stripe is the local
 * FIXTURE server with locally signed webhooks (no Stripe account, no network).
 * Each test fires its requests at once (Promise.all) and then checks the
 * invariants: no oversell, at most one order and one capture per cart, the
 * amount charged equals the order total, refunds never exceed the capture.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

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
    let admin: { headers: Record<string, string> }
    const logs: string[] = []

    const ok = { validateStatus: () => true }
    const storeHeaders = () => ({
      "x-publishable-api-key": seed.publishable_key,
    })
    const get = (path: string, headers: Record<string, string> = {}) =>
      api.get(path, { ...ok, headers: { ...storeHeaders(), ...headers } })
    const post = (path: string, body: unknown = {}) =>
      api.post(path, body, { ...ok, headers: storeHeaders() })
    const adminPost = (path: string, body: unknown = {}) =>
      api.post(path, body, { ...ok, ...admin })
    const adminDelete = (path: string) => api.delete(path, { ...ok, ...admin })
    /** Holds an order's money lock (as another instance would) until released. */
    async function holdOrderLock(orderId: string) {
      return holdKey(`ac:order-money:${orderId}`)
    }
    /** Holds one lock key (a cart id is what Medusa's webhook capture takes). */
    async function holdKey(key: string) {
      const locking = container.resolve(Modules.LOCKING) as any
      let release!: () => void
      const held = new Promise<void>((r) => (release = r))
      let taken!: () => void
      const acquired = new Promise<void>((r) => (taken = r))
      const done = locking.execute(key, () => {
        taken()
        return held
      })
      await acquired
      return async () => {
        release()
        await done
      }
    }
    const deliver = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
    const start = (cartId: string) => post(`/store/ac/checkout/${cartId}/start`)
    const query = () => container.resolve(ContainerRegistrationKeys.QUERY)

    async function variant(sku: string) {
      const { data } = await query().graph({
        entity: "product_variant",
        fields: ["id", "inventory_items.inventory_item_id"],
        filters: { sku },
      })
      const v = data[0] as any
      return {
        id: v.id as string,
        itemId: v.inventory_items[0].inventory_item_id as string,
      }
    }

    async function setStock(sku: string, quantity: number) {
      const { itemId } = await variant(sku)
      await container.resolve(Modules.INVENTORY).updateInventoryLevels([
        {
          inventory_item_id: itemId,
          location_id: seed.stock_location_id,
          stocked_quantity: quantity,
        },
      ])
    }

    /** Stocked and reserved, from the level and from the reservation rows. */
    async function stock(sku: string) {
      const { itemId } = await variant(sku)
      const inventory = container.resolve(Modules.INVENTORY)
      const [level] = await inventory.listInventoryLevels({
        inventory_item_id: itemId,
        location_id: seed.stock_location_id,
      })
      const rows = await inventory.listReservationItems({
        inventory_item_id: itemId,
      })
      return {
        stocked: Number(level.stocked_quantity),
        reserved: Number(level.reserved_quantity),
        reservationRows: rows.reduce((n, r) => n + Number(r.quantity), 0),
      }
    }

    let shopper = 0
    /** A distinct guest per cart: see the same-email test below. */
    const nextEmail = () => `guest.load.${++shopper}@example.com`

    async function readyCart(sku = SKU, quantity = 1, email = nextEmail()) {
      const created = await post("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(created.status).toBe(200)
      const cartId = created.data.cart.id as string
      const add = await post(`/store/carts/${cartId}/line-items`, {
        variant_id: (await variant(sku)).id,
        quantity,
      })
      expect(add.status).toBe(200)
      const upd = await post(`/store/carts/${cartId}`, {
        email,
        shipping_address: NL_ADDRESS,
        billing_address: NL_ADDRESS,
      })
      expect(upd.status).toBe(200)
      const opts = await get(`/store/shipping-options?cart_id=${cartId}`)
      const sm = await post(`/store/carts/${cartId}/shipping-methods`, {
        option_id: opts.data.shipping_options[0].id,
      })
      expect(sm.status).toBe(200)
      return cartId
    }

    async function cartState(cartId: string) {
      const { data } = await query().graph({
        entity: "cart",
        fields: [
          "total",
          "items.unit_price",
          "items.quantity",
          "payment_collection.amount",
          "payment_collection.payment_sessions.id",
          "payment_collection.payment_sessions.amount",
          "payment_collection.payment_sessions.data",
        ],
        filters: { id: cartId },
      })
      return data[0] as any
    }

    const cents = (v: unknown) => Math.round(Number(v) * 100)

    async function orderFor(cartId: string) {
      const links = await ordersForCart(container, cartId)
      if (!links.length) return undefined
      const { data } = await query().graph({
        entity: "order",
        fields: [
          "id",
          "status",
          "total",
          "items.unit_price",
          "items.quantity",
          "payment_collections.payments.id",
          "payment_collections.payments.amount",
          "payment_collections.payments.captures.amount",
          "payment_collections.payments.refunds.amount",
        ],
        filters: { id: links[0].order_id },
      })
      return data[0] as any
    }

    const payments = (order: any) =>
      (order.payment_collections ?? []).flatMap((pc: any) => pc.payments ?? [])

    /** Waits until the number of orders over the carts stops changing. */
    async function settledOrderCount(cartIds: string[], quietMs = 4000) {
      // Medusa delays every payment webhook job by 5 s (webhook_delay): a
      // count of 0 is not "settled" before that (B171-01).
      const notBefore = Date.now() + 5000 + quietMs
      let last = -1
      let since = Date.now()
      const until = Date.now() + 90_000
      for (;;) {
        const n = (
          await Promise.all(cartIds.map((c) => ordersForCart(container, c)))
        ).reduce((a, l) => a + l.length, 0)
        if (n !== last) {
          last = n
          since = Date.now()
        } else if (Date.now() - since >= quietMs && Date.now() >= notBefore) {
          return n
        }
        if (Date.now() > until) throw new Error("orders never settled")
        await sleep(250)
      }
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "concurrency-load@example.test" })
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
      const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as any
      for (const level of ["info", "warn", "error"]) {
        const original = logger[level].bind(logger)
        logger[level] = (...args: unknown[]) => {
          logs.push(
            args
              .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
              .join(" ")
          )
          return original(...args)
        }
      }
    })

    beforeEach(() => {
      stripe.reset()
      logs.length = 0
    })

    it("same guest email on parallel carts: a refused update succeeds on retry (Medusa core)", async () => {
      // Medusa's cart update finds or creates the guest customer by email
      // without a lock, so a parallel first use of one email can answer 400
      // "Customer with email ... already exists". Nothing is written; the
      // shopper's retry passes because the customer now exists.
      const carts = await Promise.all(
        Array.from({ length: 6 }, async () => {
          const r = await post("/store/carts", {
            region_id: seed.region_ids.nl,
          })
          return r.data.cart.id as string
        })
      )
      const update = (cartId: string) =>
        post(`/store/carts/${cartId}`, {
          email: TEST_EMAIL,
          shipping_address: NL_ADDRESS,
          billing_address: NL_ADDRESS,
        })
      const first = await Promise.all(carts.map(update))
      for (const r of first) expect([200, 400]).toContain(r.status)
      for (let i = 0; i < carts.length; i++) {
        if (first[i].status === 200) continue
        expect((await update(carts[i])).status).toBe(200)
      }
      const customers = await container
        .resolve(Modules.CUSTOMER)
        .listCustomers({ email: TEST_EMAIL })
      expect(customers).toHaveLength(1)
    })

    it("last unit: parallel checkouts and payments never oversell", async () => {
      const N = 10
      await setStock(SKU, 1)
      const carts = await Promise.all(
        Array.from({ length: N }, () => readyCart(SKU, 1))
      )
      // Start checks availability but reserves nothing, so all may start.
      const started = await Promise.all(carts.map(start))
      expect(started.map((r) => r.status)).toEqual(Array(N).fill(200))

      // Every customer pays at once; every webhook arrives at once.
      const events = await Promise.all(
        carts.map(async (cartId) => {
          const ps = (await cartState(cartId)).payment_collection
            .payment_sessions[0]
          const session = stripe.markPaid(ps.data.checkout_session_id)
          return signedEvent("checkout.session.completed", session)
        })
      )
      const delivered = await Promise.all(
        events.map((e) => deliver(e.payload, e.header))
      )
      expect(delivered.every((r) => r.status === 200)).toBe(true)

      await waitFor(
        async () =>
          (
            await Promise.all(carts.map((c) => ordersForCart(container, c)))
          ).some((l) => l.length > 0),
        { timeoutMs: 60_000 }
      )
      expect(await settledOrderCount(carts)).toBe(1)
      const s = await stock(SKU)
      expect(s.stocked).toBe(1)
      expect(s.reserved).toBe(1)
      expect(s.reservationRows).toBe(1)

      // The paid carts without an order are never silently lost: past the
      // threshold each one reports needs_attention (AG6-01) for a refund.
      const previous = process.env.PAYMENT_UNRECONCILED_MINUTES
      process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
      try {
        let losers = 0
        for (let i = 0; i < N; i++) {
          if ((await ordersForCart(container, carts[i])).length) continue
          losers++
          const st = await get(
            `/store/ac/orders/${started[i].data.order_ref}/status`,
            { "x-ac-order-token": started[i].data.access_token }
          )
          expect(st.data.state).toBe("needs_attention")
        }
        expect(losers).toBe(N - 1)
      } finally {
        if (previous === undefined)
          delete process.env.PAYMENT_UNRECONCILED_MINUTES
        else process.env.PAYMENT_UNRECONCILED_MINUTES = previous
      }
    })

    it("parallel starts of one cart leave one open Stripe session that matches the cart", async () => {
      const previous = process.env.START_RATE_LIMIT
      process.env.START_RATE_LIMIT = "1000"
      try {
        const cartId = await readyCart(SKU, 2)
        const results = await Promise.all(
          Array.from({ length: 15 }, () => start(cartId))
        )
        const statuses = results.map((r) => r.status)
        expect(statuses.every((s) => s === 200 || s === 409)).toBe(true)
        expect(statuses).toContain(200)

        const cart = await cartState(cartId)
        const sessions = cart.payment_collection.payment_sessions
        expect(sessions).toHaveLength(1)
        expect(cents(sessions[0].amount)).toBe(cents(cart.total))
        const open = [...stripe.sessions.values()].filter(
          (s) => s.status === "open"
        )
        expect(open).toHaveLength(1)
        expect(open[0].id).toBe(sessions[0].data.checkout_session_id)
        expect(open[0].amount_total).toBe(cents(cart.total))
        // One order_ref for the cart, whichever call answered.
        const refs = new Set(
          results.filter((r) => r.status === 200).map((r) => r.data.order_ref)
        )
        expect(refs.size).toBe(1)
      } finally {
        if (previous === undefined) delete process.env.START_RATE_LIMIT
        else process.env.START_RATE_LIMIT = previous
      }
    })

    it("price changes racing checkout start: what is charged is what the order says", async () => {
      const { updateProductVariantsWorkflow } =
        await import("@medusajs/medusa/core-flows")
      const { id: variantId } = await variant(SKU)
      const setPrice = (amount: number) =>
        updateProductVariantsWorkflow(container).run({
          input: {
            product_variants: [
              { id: variantId, prices: [{ currency_code: "eur", amount }] },
            ],
          },
        })
      const carts = await Promise.all(
        Array.from({ length: 8 }, () => readyCart(SKU, 1))
      )
      const [results] = await Promise.all([
        Promise.all(carts.map(start)),
        (async () => {
          for (const amount of [14.95, 12.95, 15.5, 14.95]) {
            await setPrice(amount)
            await sleep(30)
          }
        })(),
      ])
      for (const r of results) {
        expect([200, 409]).toContain(r.status)
        if (r.status === 409) expect(r.data.code).toBe("price_changed")
      }
      // B175-06: once prices settle, every refused cart starts. A cart repriced
      // during the race may be refused once more (its price moved again), never
      // a second time: the reprice must give it the price the check computes.
      for (let i = 0; i < carts.length; i++) {
        if (results[i].status !== 409) continue
        let again = await start(carts[i])
        if (again.status === 409 && again.data.code === "price_changed") {
          again = await start(carts[i])
        }
        expect(again.status).toBe(200)
        // Handed out at the settled price, never at a stale one.
        const lines = (await cartState(carts[i])).items
        expect(lines.map((l: any) => cents(l.unit_price))).toEqual([1495])
        results[i] = again
      }

      const paid: string[] = []
      for (let i = 0; i < carts.length; i++) {
        if (results[i].status !== 200) continue
        const cart = await cartState(carts[i])
        const ps = cart.payment_collection.payment_sessions[0]
        const cs = stripe.mustGet(ps.data.checkout_session_id)
        // Session, Stripe amount and cart total agree at hand-out.
        expect(cents(ps.amount)).toBe(cents(cart.total))
        expect(cs.amount_total).toBe(cents(cart.total))
        const session = stripe.markPaid(cs.id)
        const ev = signedEvent("checkout.session.completed", session)
        expect((await deliver(ev.payload, ev.header)).status).toBe(200)
        paid.push(carts[i])
      }
      // B175-06: no cart is left behind at 409 (the test used to pay 0 carts).
      expect(paid).toHaveLength(carts.length)
      await settledOrderCount(paid)
      for (const cartId of paid) {
        const order = await orderFor(cartId)
        const charged = stripe.mustGet(
          (await cartState(cartId)).payment_collection.payment_sessions[0].data
            .checkout_session_id
        ).amount_total
        if (!order) {
          // Allowed only if the completion hook refused (binding changed).
          expect(logs.some((l) => l.includes("payment.binding_mismatch"))).toBe(
            true
          )
          continue
        }
        expect(cents(order.total)).toBe(charged)
        const [p] = payments(order)
        expect(cents(p.amount)).toBe(charged)
      }
    })

    it("a storm of duplicate webhooks makes one order and one capture per cart", async () => {
      const carts = await Promise.all(
        Array.from({ length: 5 }, () => readyCart(SKU, 1))
      )
      const started = await Promise.all(carts.map(start))
      expect(started.every((r) => r.status === 200)).toBe(true)
      const deliveries: Promise<any>[] = []
      for (const cartId of carts) {
        const ps = (await cartState(cartId)).payment_collection
          .payment_sessions[0]
        const session = stripe.markPaid(ps.data.checkout_session_id)
        const completed = signedEvent("checkout.session.completed", session)
        const asyncOk = signedEvent(
          "checkout.session.async_payment_succeeded",
          session
        )
        for (let i = 0; i < 20; i++)
          deliveries.push(deliver(completed.payload, completed.header))
        for (let i = 0; i < 5; i++)
          deliveries.push(deliver(asyncOk.payload, asyncOk.header))
        // Same session, fresh event ids (a resend Stripe could make).
        for (let i = 0; i < 3; i++) {
          const fresh = signedEvent("checkout.session.completed", session)
          deliveries.push(deliver(fresh.payload, fresh.header))
        }
      }
      const res = await Promise.all(deliveries)
      expect(res.every((r) => r.status === 200)).toBe(true)
      // Per cart 1 + 1 + 3 distinct ids are processed, the rest are duplicates.
      expect(res.filter((r) => r.data?.duplicate === true)).toHaveLength(
        carts.length * (19 + 4)
      )
      await waitFor(
        async () =>
          (
            await Promise.all(carts.map((c) => ordersForCart(container, c)))
          ).every((l) => l.length > 0),
        { timeoutMs: 60_000 }
      )
      expect(await settledOrderCount(carts)).toBe(carts.length)
      for (const cartId of carts) {
        expect(await ordersForCart(container, cartId)).toHaveLength(1)
        const order = await orderFor(cartId)
        const ps = payments(order)
        expect(ps).toHaveLength(1)
        expect(ps[0].captures).toHaveLength(1)
        expect(cents(ps[0].captures[0].amount)).toBe(cents(order.total))
      }
    })

    it("concurrent cancels and refunds of a paid order: one outcome, no refund beyond the capture, stock released once", async () => {
      // On main the provider automates no refund (owner prompt 5.2): its
      // refundPayment asks a person and throws, so Medusa records no refund.
      // Medusa's cancel still cancels a paid order without a refund (finding
      // F-01; the guard on task/AG-015-F01 turns that into 409
      // refund_required). Either way, under a burst of cancels and refunds:
      // at most one cancel wins, no refund row exceeds the capture, and the
      // stock matches the order state (released once if cancelled, still
      // reserved if not). Before the order lock a cancel racing a refund
      // left a cancelled order with its stock still reserved.
      await setStock(SKU, 5)
      const cartId = await readyCart(SKU, 2)
      const started = await start(cartId)
      expect(started.status).toBe(200)
      const ps = (await cartState(cartId)).payment_collection
        .payment_sessions[0]
      const session = stripe.markPaid(ps.data.checkout_session_id)
      const ev = signedEvent("checkout.session.completed", session)
      expect((await deliver(ev.payload, ev.header)).status).toBe(200)
      await waitFor(async () => {
        const o = await orderFor(cartId)
        return payments(o ?? {})[0]?.captures?.length === 1
      })
      const order = await orderFor(cartId)
      const payment = payments(order)[0]
      const captured = cents(payment.captures[0].amount)
      expect((await stock(SKU)).reserved).toBe(2)

      const cancels = Array.from({ length: 3 }, () =>
        adminPost(`/admin/orders/${order.id}/cancel`)
      )
      const refunds = [
        ...Array.from({ length: 3 }, () =>
          adminPost(`/admin/payments/${payment.id}/refund`, {
            amount: Number(payment.amount),
          })
        ),
        ...Array.from({ length: 3 }, () =>
          adminPost(`/admin/payments/${payment.id}/refund`, { amount: 1 })
        ),
      ]
      const [c, r] = await Promise.all([
        Promise.all(cancels),
        Promise.all(refunds),
      ])
      const won = c.filter((x) => x.status === 200).length
      expect(won).toBeLessThanOrEqual(1)
      for (const x of [...c, ...r]) expect(x.status).toBeLessThan(500)
      for (const x of r) expect(x.status).not.toBe(200)
      await sleep(1500)

      const after = await orderFor(cartId)
      const [p] = payments(after)
      const refunded = (p.refunds ?? []).reduce(
        (n: number, x: any) => n + cents(x.amount),
        0
      )
      expect(refunded).toBeLessThanOrEqual(captured)
      expect(p.captures).toHaveLength(1)
      const s = await stock(SKU)
      if (after.status === "canceled") {
        expect(won).toBe(1)
        expect(s).toEqual({ stocked: 5, reserved: 0, reservationRows: 0 })
      } else {
        expect(won).toBe(0)
        expect(s).toEqual({ stocked: 5, reserved: 2, reservationRows: 2 })
      }
      expect(
        logs.filter((l) => l.includes("payment.refund_required")).length
      ).toBeGreaterThan(0)
    })

    it("every locked route answers 409 order_busy while the order's lock is held", async () => {
      await setStock(SKU, 5)
      const cartId = await readyCart(SKU, 2)
      expect((await start(cartId)).status).toBe(200)
      const ps = (await cartState(cartId)).payment_collection
        .payment_sessions[0]
      const session = stripe.markPaid(ps.data.checkout_session_id)
      const ev = signedEvent("checkout.session.completed", session)
      expect((await deliver(ev.payload, ev.header)).status).toBe(200)
      await waitFor(async () => {
        const o = await orderFor(cartId)
        return payments(o ?? {})[0]?.captures?.length === 1
      })
      const order = await orderFor(cartId)
      const { data } = await query().graph({
        entity: "order",
        fields: ["items.id", "payment_collections.id"],
        filters: { id: order.id },
      })
      const lineId = (data[0] as any).items[0].id
      const pcId = (data[0] as any).payment_collections[0].id
      const payId = payments(order)[0].id

      const previous = process.env.ORDER_LOCK_WAIT_SECONDS
      process.env.ORDER_LOCK_WAIT_SECONDS = "1"
      const release = await holdOrderLock(order.id)
      try {
        const calls: [string, () => Promise<any>][] = [
          ["cancel", () => adminPost(`/admin/orders/${order.id}/cancel`)],
          [
            "fulfilment",
            () =>
              adminPost(`/admin/orders/${order.id}/fulfillments`, {
                items: [{ id: lineId, quantity: 1 }],
              }),
          ],
          ["order update", () => adminPost(`/admin/orders/${order.id}`, {})],
          [
            "order edit",
            () => adminPost("/admin/order-edits", { order_id: order.id }),
          ],
          [
            "order edit request",
            () => adminPost(`/admin/order-edits/${order.id}/request`),
          ],
          [
            "claim",
            () =>
              adminPost("/admin/claims", {
                order_id: order.id,
                type: "refund",
              }),
          ],
          [
            "exchange",
            () => adminPost("/admin/exchanges", { order_id: order.id }),
          ],
          ["return", () => adminPost("/admin/returns", { order_id: order.id })],
          [
            "refund",
            () => adminPost(`/admin/payments/${payId}/refund`, { amount: 1 }),
          ],
          ["capture", () => adminPost(`/admin/payments/${payId}/capture`, {})],
          [
            "mark as paid",
            () =>
              adminPost(`/admin/payment-collections/${pcId}/mark-as-paid`, {
                order_id: order.id,
              }),
          ],
          [
            "delete collection",
            () => adminDelete(`/admin/payment-collections/${pcId}`),
          ],
        ]
        const answers: Record<string, string> = {}
        for (const [name, call] of calls) {
          const r = await call()
          answers[name] = `${r.status} ${r.data?.code ?? ""}`.trim()
        }
        expect(answers).toEqual(
          Object.fromEntries(calls.map(([n]) => [n, "409 order_busy"]))
        )
      } finally {
        await release()
        if (previous === undefined) delete process.env.ORDER_LOCK_WAIT_SECONDS
        else process.env.ORDER_LOCK_WAIT_SECONDS = previous
      }
      // Nothing ran: still paid, captured once, stock still reserved.
      const after = await orderFor(cartId)
      expect(after.status).toBe("pending")
      expect(payments(after)[0].captures).toHaveLength(1)
      expect((await stock(SKU)).reserved).toBe(2)

      // Unknown targets reach Medusa's own answer (the lookups are valid).
      for (const path of [
        "/admin/claims/claim_missing/request",
        "/admin/exchanges/exchange_missing/request",
        "/admin/returns/return_missing/request",
        "/admin/payments/pay_missing/refund",
        "/admin/payment-collections/pc_missing/mark-as-paid",
      ]) {
        const r = await adminPost(path, {})
        expect([400, 404]).toContain(r.status)
      }
    })

    it("a cancel waiting for the order's lock runs once it is released", async () => {
      await setStock(SKU, 5)
      const { createOrderWorkflow } =
        await import("@medusajs/medusa/core-flows")
      const v = await variant(SKU)
      const { result: order } = await createOrderWorkflow(container).run({
        input: {
          region_id: seed.region_ids.nl,
          sales_channel_id: seed.sales_channel_id,
          email: nextEmail(),
          currency_code: "eur",
          shipping_address: NL_ADDRESS,
          billing_address: NL_ADDRESS,
          items: [{ variant_id: v.id, quantity: 1 }],
        } as any,
      })
      const release = await holdOrderLock(order.id)
      const t0 = Date.now()
      const pending = adminPost(`/admin/orders/${order.id}/cancel`)
      await sleep(1000)
      await release()
      const r = await pending
      expect(r.status).toBe(200)
      expect(Date.now() - t0).toBeGreaterThanOrEqual(1000)
      expect(r.data.order.status).toBe("canceled")
    })

    it("AG-015-12b: a webhook capture waits for the cart lock the order guard takes", async () => {
      // Medusa's processPaymentWorkflow authorises and captures under the
      // cart's lock (bare cart id). The guard takes that key after the
      // order key, so while an admin money action holds it the webhook
      // neither captures nor creates the order.
      await setStock(SKU, 5)
      const cartId = await readyCart(SKU, 1)
      expect((await start(cartId)).status).toBe(200)
      const ps = (await cartState(cartId)).payment_collection
        .payment_sessions[0]
      const session = stripe.markPaid(ps.data.checkout_session_id)
      const ev = signedEvent("checkout.session.completed", session)
      const release = await holdKey(cartId)
      let released = false
      try {
        expect((await deliver(ev.payload, ev.header)).status).toBe(200)
        await sleep(3000)
        const { data: caps } = await query().graph({
          entity: "payment",
          fields: ["id", "captures.id"],
          filters: { payment_session_id: ps.id },
        })
        expect(caps.flatMap((p: any) => p.captures ?? [])).toHaveLength(0)
        expect(await ordersForCart(container, cartId)).toHaveLength(0)
      } finally {
        await release()
        released = true
      }
      expect(released).toBe(true)
      await waitFor(
        async () =>
          payments((await orderFor(cartId)) ?? {})[0]?.captures?.length === 1,
        { timeoutMs: 40_000 }
      )
    })

    it("AG-015-12b: admin money and fulfilment routes answer 409 while a webhook holds the cart, and fulfilment-module routes take the order lock", async () => {
      await setStock(SKU, 5)
      const cartId = await readyCart(SKU, 2)
      expect((await start(cartId)).status).toBe(200)
      const ps = (await cartState(cartId)).payment_collection
        .payment_sessions[0]
      const session = stripe.markPaid(ps.data.checkout_session_id)
      const ev = signedEvent("checkout.session.completed", session)
      expect((await deliver(ev.payload, ev.header)).status).toBe(200)
      await waitFor(async () => {
        const o = await orderFor(cartId)
        return payments(o ?? {})[0]?.captures?.length === 1
      })
      const order = await orderFor(cartId)
      const { data } = await query().graph({
        entity: "order",
        fields: ["items.id", "items.variant_id"],
        filters: { id: order.id },
      })
      const lineId = (data[0] as any).items[0].id
      const payId = payments(order)[0].id
      const made = await adminPost(`/admin/orders/${order.id}/fulfillments`, {
        items: [{ id: lineId, quantity: 1 }],
      })
      expect(made.status).toBe(200)
      const { data: links } = await query().graph({
        entity: "order_fulfillment",
        fields: ["fulfillment_id"],
        filters: { order_id: order.id },
      })
      const fulId = (links[0] as any).fulfillment_id as string
      expect(fulId).toBeTruthy()

      const previous = process.env.ORDER_LOCK_WAIT_SECONDS
      process.env.ORDER_LOCK_WAIT_SECONDS = "1"
      const answers = async (calls: [string, () => Promise<any>][]) => {
        const out: Record<string, string> = {}
        for (const [name, call] of calls) {
          const r = await call()
          out[name] = `${r.status} ${r.data?.code ?? ""}`.trim()
        }
        return out
      }
      const busy = (calls: [string, unknown][]) =>
        Object.fromEntries(calls.map(([n]) => [n, "409 order_busy"]))
      try {
        // 1. The cart key held, as a running webhook capture holds it.
        const releaseCart = await holdKey(cartId)
        const cartCalls: [string, () => Promise<any>][] = [
          ["cancel", () => adminPost(`/admin/orders/${order.id}/cancel`)],
          [
            "refund",
            () => adminPost(`/admin/payments/${payId}/refund`, { amount: 1 }),
          ],
          [
            "fulfilment",
            () =>
              adminPost(`/admin/orders/${order.id}/fulfillments`, {
                items: [{ id: lineId, quantity: 1 }],
              }),
          ],
          [
            "fulfilment cancel",
            () => adminPost(`/admin/fulfillments/${fulId}/cancel`),
          ],
        ]
        try {
          expect(await answers(cartCalls)).toEqual(busy(cartCalls))
        } finally {
          await releaseCart()
        }
        // 2. Fulfilment-module routes take the order's lock (IR-W2-51 R1).
        const releaseOrder = await holdOrderLock(order.id)
        const fulCalls: [string, () => Promise<any>][] = [
          [
            "fulfilment cancel",
            () => adminPost(`/admin/fulfillments/${fulId}/cancel`),
          ],
          [
            "shipment",
            () =>
              adminPost(`/admin/fulfillments/${fulId}/shipment`, {
                labels: [],
              }),
          ],
          [
            "fulfilment create",
            () =>
              adminPost("/admin/fulfillments", {
                order_id: order.id,
                location_id: "sloc_unused",
                provider_id: "manual_manual",
                delivery_address: {},
                items: [],
                labels: [],
                data: null,
                metadata: null,
              }),
          ],
        ]
        try {
          expect(await answers(fulCalls)).toEqual(busy(fulCalls))
        } finally {
          await releaseOrder()
        }
      } finally {
        if (previous === undefined) delete process.env.ORDER_LOCK_WAIT_SECONDS
        else process.env.ORDER_LOCK_WAIT_SECONDS = previous
      }
      // Nothing ran: still pending and captured once, one live fulfilment.
      const after = await orderFor(cartId)
      expect(after.status).toBe("pending")
      expect(payments(after)[0].captures).toHaveLength(1)
      const { data: ful } = await query().graph({
        entity: "fulfillment",
        fields: ["id", "canceled_at", "shipped_at"],
        filters: { id: fulId },
      })
      expect((ful[0] as any).canceled_at).toBeNull()
      expect((ful[0] as any).shipped_at).toBeNull()
      // Unlocked, the fulfilment-module cancel runs.
      expect(
        (await adminPost(`/admin/fulfillments/${fulId}/cancel`)).status
      ).toBe(200)
      // An unknown fulfilment reaches Medusa's own answer.
      expect([400, 404]).toContain(
        (await adminPost("/admin/fulfillments/ful_missing/cancel")).status
      )
    })

    // Medusa's processPaymentWorkflow waits at most 30 s for the cart's lock
    // and then fails (in production the Redis event bus retries it 3 times,
    // without backoff; the in-process bus here runs it once). What happens
    // to the money when it gives up:
    it("AG-015-12b: a webhook that gives up on the cart lock of an existing order loses no capture", async () => {
      // The guard holds the cart key only for an order that exists. An order
      // only exists once its payment is captured (the provider reports
      // CAPTURED, so Medusa records the capture when it authorises), so a
      // webhook that gives up there has nothing left to capture.
      await setStock(SKU, 5)
      const cartId = await readyCart(SKU, 1)
      expect((await start(cartId)).status).toBe(200)
      const ps = (await cartState(cartId)).payment_collection
        .payment_sessions[0]
      const session = stripe.markPaid(ps.data.checkout_session_id)
      const first = signedEvent("checkout.session.completed", session)
      expect((await deliver(first.payload, first.header)).status).toBe(200)
      await waitFor(async () => {
        const o = await orderFor(cartId)
        return payments(o ?? {})[0]?.captures?.length === 1
      })
      const before = await orderFor(cartId)

      const release = await holdKey(cartId)
      try {
        const again = signedEvent(
          "checkout.session.async_payment_succeeded",
          session
        )
        expect((await deliver(again.payload, again.header)).status).toBe(200)
        // Delay 5 s + lock wait 30 s, then the workflow fails.
        await sleep(38_000)
      } finally {
        await release()
      }
      await sleep(2000)
      const after = await orderFor(cartId)
      expect(after.status).toBe(before.status)
      expect(payments(after)).toHaveLength(1)
      expect(payments(after)[0].captures).toHaveLength(1)
      expect(cents(payments(after)[0].captures[0].amount)).toBe(
        cents(after.total)
      )
      const { data } = await query().graph({
        entity: "payment",
        fields: ["captured_at"],
        filters: { id: payments(after)[0].id },
      })
      expect((data[0] as any).captured_at).toBeTruthy()
      expect(await ordersForCart(container, cartId)).toHaveLength(1)
    })

    /** A cart paid at Stripe whose webhook is delivered while the cart is held. */
    async function paidWhileCartHeld(holdMs: number) {
      await setStock(SKU, 5)
      const cartId = await readyCart(SKU, 1)
      expect((await start(cartId)).status).toBe(200)
      const ps = (await cartState(cartId)).payment_collection
        .payment_sessions[0]
      const session = stripe.markPaid(ps.data.checkout_session_id)
      const ev = signedEvent("checkout.session.completed", session)
      const release = await holdKey(cartId)
      try {
        expect((await deliver(ev.payload, ev.header)).status).toBe(200)
        await sleep(holdMs)
      } finally {
        await release()
      }
      return { cartId, psId: ps.id as string }
    }

    it("AG-015-12b: a webhook that gives up on the cart lock once is recovered by the event-bus retry", async () => {
      // First attempt: 5 s delay + 30 s lock wait, fails. The Redis event bus
      // retries at once (3 attempts); the cart is free by then.
      const { cartId } = await paidWhileCartHeld(38_000)
      expect(
        logs.some((l) =>
          l.includes(
            "One or more subscribers of payment.webhook_received failed"
          )
        )
      ).toBe(true)
      await waitFor(
        async () =>
          payments((await orderFor(cartId)) ?? {})[0]?.captures?.length === 1,
        { timeoutMs: 60_000 }
      )
      expect(await ordersForCart(container, cartId)).toHaveLength(1)
      const order = await orderFor(cartId)
      expect(payments(order)).toHaveLength(1)
      expect(payments(order)[0].captures).toHaveLength(1)
      expect(cents(payments(order)[0].captures[0].amount)).toBe(
        cents(order.total)
      )
    })

    it("AG-015-12b: a webhook that exhausts its retries on the cart lock raises the unreconciled-payment alert and one ops exception", async () => {
      // Held past all 3 attempts (5 s + 3 x 30 s): Stripe has the money,
      // Medusa has neither capture nor order. Nothing is lost silently: the
      // detection job finds the paid Checkout Session and alerts once.
      const { cartId, psId } = await paidWhileCartHeld(100_000)
      await sleep(2000)
      expect(await ordersForCart(container, cartId)).toHaveLength(0)
      const { data: pays } = await query().graph({
        entity: "payment",
        fields: ["id"],
        filters: { payment_session_id: psId },
      })
      expect(pays).toHaveLength(0)

      const previous = process.env.PAYMENT_UNRECONCILED_MINUTES
      process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
      try {
        const later = Date.now() + 6 * 60_000
        expect(await detectUnreconciledPayments(container, later)).toEqual([
          psId,
        ])
        // Once per payment session.
        expect(await detectUnreconciledPayments(container, later)).toEqual([])
      } finally {
        if (previous === undefined)
          delete process.env.PAYMENT_UNRECONCILED_MINUTES
        else process.env.PAYMENT_UNRECONCILED_MINUTES = previous
      }
      expect(
        logs.some((l) => l.includes("payment.unreconciled") && l.includes(psId))
      ).toBe(true)
      // And one ops exception for the control centre (idempotent).
      const stores = container.resolve("store_launch") as any
      const storeId =
        (await stores.findStoreByChannel(seed.sales_channel_id))?.id ??
        seed.sales_channel_id
      const ops = container.resolve("ops_exception") as any
      const { exceptions } = await ops.list({ store_id: storeId })
      const mine = exceptions.filter((e: any) => e.subject_id === psId)
      expect(mine).toHaveLength(1)
      expect(mine[0]).toMatchObject({
        kind: "payment_uncertain",
        subject_type: "payment_session",
        reason_code: "payment_unreconciled",
      })
    })

    it("parallel cancels of an unpaid order release its stock exactly once", async () => {
      // An order without payment (built directly): cancel is allowed, so the
      // race between the cancels themselves shows. Before the order lock a
      // losing cancel's compensation put the released reservations back.
      await setStock(SKU, 5)
      const { createOrderWorkflow } =
        await import("@medusajs/medusa/core-flows")
      const v = await variant(SKU)
      const { result: order } = await createOrderWorkflow(container).run({
        input: {
          region_id: seed.region_ids.nl,
          sales_channel_id: seed.sales_channel_id,
          email: nextEmail(),
          currency_code: "eur",
          shipping_address: NL_ADDRESS,
          billing_address: NL_ADDRESS,
          items: [{ variant_id: v.id, quantity: 3 }],
        } as any,
      })
      const { data } = await query().graph({
        entity: "order",
        fields: ["items.id"],
        filters: { id: order.id },
      })
      await container.resolve(Modules.INVENTORY).createReservationItems([
        {
          line_item_id: (data[0] as any).items[0].id,
          inventory_item_id: v.itemId,
          location_id: seed.stock_location_id,
          quantity: 3,
        },
      ])
      expect((await stock(SKU)).reserved).toBe(3)

      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          adminPost(`/admin/orders/${order.id}/cancel`)
        )
      )
      const statuses = results.map((r) => r.status)
      expect(statuses.filter((s) => s === 200)).toHaveLength(1)
      for (const s of statuses) expect([200, 400, 409]).toContain(s)
      await sleep(1000)
      const { data: after } = await query().graph({
        entity: "order",
        fields: ["status"],
        filters: { id: order.id },
      })
      expect((after[0] as any).status).toBe("canceled")
      expect(await stock(SKU)).toEqual({
        stocked: 5,
        reserved: 0,
        reservationRows: 0,
      })
    })

    it("B128-01: a supplier sync lowering stock to 0 during payment makes no order and flags the paid cart", async () => {
      await setStock(SKU, 1)
      const cartId = await readyCart(SKU, 1)
      const started = await start(cartId)
      expect(started.status).toBe(200)
      // The supplier sells its last unit elsewhere; our sync writes 0 while
      // the customer is on the Stripe page.
      await setStock(SKU, 0)
      const ps = (await cartState(cartId)).payment_collection
        .payment_sessions[0]
      const e = signedEvent(
        "checkout.session.completed",
        stripe.markPaid(ps.data.checkout_session_id)
      )
      expect((await deliver(e.payload, e.header)).status).toBe(200)
      expect(await settledOrderCount([cartId])).toBe(0)
      expect(await stock(SKU)).toEqual({
        stocked: 0,
        reserved: 0,
        reservationRows: 0,
      })
      const previous = process.env.PAYMENT_UNRECONCILED_MINUTES
      process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
      try {
        const st = await get(
          `/store/ac/orders/${started.data.order_ref}/status`,
          {
            "x-ac-order-token": started.data.access_token,
          }
        )
        expect(st.data.state).toBe("needs_attention")
      } finally {
        if (previous === undefined)
          delete process.env.PAYMENT_UNRECONCILED_MINUTES
        else process.env.PAYMENT_UNRECONCILED_MINUTES = previous
      }
    })

    it("B128-01: cancelling an order whose units the sync clamped (supplier out of stock) leaves no phantom stock", async () => {
      const SUP_ID = "b128sup"
      const v = await variant(SKU)
      const { data: pv } = await query().graph({
        entity: "product_variant",
        fields: ["product.id", "product.external_id"],
        filters: { id: v.id },
      })
      const productId = (pv[0] as any).product.id as string
      const oldExternal = (pv[0] as any).product.external_id ?? null
      const products = container.resolve(Modules.PRODUCT)
      const offers = container.resolve(SUPPLIER_OFFER_MODULE) as any
      await products.updateProducts(productId, {
        external_id: `${supplierSourceId(SUP_ID)}:MUG`,
      })
      const [offer] = await offers.createSupplierOffers([
        {
          supplier_id: SUP_ID,
          external_variant_id: "MUG",
          variant_id: v.id,
          product_id: productId,
          stock_state: "out_of_stock",
          stock_quantity: 0,
        },
      ])
      try {
        // The AG8-21 state: supplier has none, stocked held at the order's 2.
        await setStock(SKU, 2)
        const { createOrderWorkflow } =
          await import("@medusajs/medusa/core-flows")
        const { result: order } = await createOrderWorkflow(container).run({
          input: {
            region_id: seed.region_ids.nl,
            sales_channel_id: seed.sales_channel_id,
            email: nextEmail(),
            currency_code: "eur",
            shipping_address: NL_ADDRESS,
            billing_address: NL_ADDRESS,
            items: [{ variant_id: v.id, quantity: 2 }],
          } as any,
        })
        const { data } = await query().graph({
          entity: "order",
          fields: ["items.id"],
          filters: { id: order.id },
        })
        await container.resolve(Modules.INVENTORY).createReservationItems([
          {
            line_item_id: (data[0] as any).items[0].id,
            inventory_item_id: v.itemId,
            location_id: seed.stock_location_id,
            quantity: 2,
          },
        ])
        expect(await stock(SKU)).toEqual({
          stocked: 2,
          reserved: 2,
          reservationRows: 2,
        })
        expect(
          (await adminPost(`/admin/orders/${order.id}/cancel`)).status
        ).toBe(200)
        // order.canceled: the release subscriber lowers stocked to the supplier's 0.
        await waitFor(async () => (await stock(SKU)).stocked === 0, {
          timeoutMs: 30_000,
        })
        expect(await stock(SKU)).toEqual({
          stocked: 0,
          reserved: 0,
          reservationRows: 0,
        })
      } finally {
        await offers.deleteSupplierOffers([offer.id])
        await products.updateProducts(productId, { external_id: oldExternal })
      }
    })
  },
})
