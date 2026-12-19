import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { memoryOutbox } from "../../src/modules/notifications/providers/email/memory-outbox"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import { detectUnreconciledPayments } from "../../src/modules/notifications/detection"

/**
 * B114-08: checkout races not covered by concurrency-load.spec.ts (which has
 * last-unit oversell, parallel starts, price changes and webhook storms).
 * Real Postgres, Redis locking and the HTTP server; Stripe is the local
 * fixture with locally signed webhooks. Each test fires at once, then checks:
 * - no oversell and no stock left reserved by a cart that did not become an
 *   order;
 * - at most one order per cart, and no order whose total differs from the
 *   amount Stripe charged;
 * - a promotion with a usage limit is never used beyond it;
 * - every charged cart either has an order or ends in needs_attention.
 */

applyTestEnv()
// IR-W2-231: the double-submit case asserts the operator alert mail.
process.env.MAIL_TRANSPORT = "memory"
process.env.NOTIFY_OPERATOR_EMAIL = "ops@example.com"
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
    const logs: string[] = []

    const ok = { validateStatus: () => true }
    const storeHeaders = () => ({
      "x-publishable-api-key": seed.publishable_key,
    })
    const get = (path: string, headers: Record<string, string> = {}) =>
      api.get(path, { ...ok, headers: { ...storeHeaders(), ...headers } })
    const post = (path: string, body: unknown = {}) =>
      api.post(path, body, { ...ok, headers: storeHeaders() })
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
    const cents = (v: unknown) => Math.round(Number(v) * 100)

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

    async function stock(sku: string) {
      const { itemId } = await variant(sku)
      const inventory = container.resolve(Modules.INVENTORY)
      const [level] = await inventory.listInventoryLevels({
        inventory_item_id: itemId,
        location_id: seed.stock_location_id,
      })
      return {
        stocked: Number(level.stocked_quantity),
        reserved: Number(level.reserved_quantity),
      }
    }

    let shopper = 0
    const nextEmail = () => `guest.race.${++shopper}@example.com`

    async function readyCart(sku = SKU, quantity = 1) {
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
        email: nextEmail(),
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

    async function sessionOf(cartId: string) {
      const { data } = await query().graph({
        entity: "cart",
        fields: [
          "total",
          "completed_at",
          "items.id",
          "items.quantity",
          "payment_collection.payment_sessions.id",
          "payment_collection.payment_sessions.amount",
          "payment_collection.payment_sessions.data",
        ],
        filters: { id: cartId },
      })
      return data[0] as any
    }

    async function started(cartId: string) {
      const res = await start(cartId)
      expect(res.status).toBe(200)
      const cart = await sessionOf(cartId)
      const ps = cart.payment_collection.payment_sessions[0]
      return {
        cartId,
        orderRef: res.data.order_ref as string,
        token: res.data.access_token as string,
        psId: ps.id as string,
        csId: ps.data.checkout_session_id as string,
      }
    }

    async function orderFor(cartId: string) {
      const links = await ordersForCart(container, cartId)
      if (!links.length) return undefined
      const { data } = await query().graph({
        entity: "order",
        fields: [
          "id",
          "total",
          "discount_total",
          "items.quantity",
          "payment_collections.payments.amount",
          "payment_collections.payments.captures.amount",
        ],
        filters: { id: links[0].order_id },
      })
      return data[0] as any
    }

    /** Waits until the number of orders over the carts stops changing. */
    async function settledOrderCount(cartIds: string[], quietMs = 10_000) {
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
        } else if (Date.now() - since >= quietMs) {
          return n
        }
        if (Date.now() > until) throw new Error("orders never settled")
        await sleep(250)
      }
    }

    const statusOf = (orderRef: string, token: string) =>
      get(`/store/ac/orders/${orderRef}/status`, {
        "x-ac-order-token": token,
      })

    /** Status with the unreconciled threshold at 0 (as after 10 minutes). */
    async function statusNow(orderRef: string, token: string) {
      const previous = process.env.PAYMENT_UNRECONCILED_MINUTES
      process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
      try {
        return (await statusOf(orderRef, token)).data.state as string
      } finally {
        if (previous === undefined)
          delete process.env.PAYMENT_UNRECONCILED_MINUTES
        else process.env.PAYMENT_UNRECONCILED_MINUTES = previous
      }
    }

    async function accessRecord(cartId: string) {
      const oa = container.resolve(ORDER_ACCESS_MODULE) as any
      const [r] = await oa.listOrderAccesses({ cart_id: cartId })
      return r
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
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

    beforeEach(async () => {
      stripe.reset()
      logs.length = 0
      await setStock(SKU, 1000)
    })

    it("double submit: direct cart completes in parallel are all refused; only the webhook makes the order", async () => {
      const s = await started(await readyCart())
      // AG6-02: shoppers cannot complete a cart themselves, even in a burst.
      const direct = await Promise.all(
        Array.from({ length: 8 }, () =>
          post(`/store/carts/${s.cartId}/complete`)
        )
      )
      for (const r of direct) expect(r.status).toBeGreaterThanOrEqual(400)
      expect(await ordersForCart(container, s.cartId)).toHaveLength(0)

      // A paid webhook racing more completes and starts: one order, one capture.
      const session = stripe.markPaid(s.csId)
      const ev = signedEvent("checkout.session.completed", session)
      const [hook, ...rest] = await Promise.all([
        deliver(ev.payload, ev.header),
        ...Array.from({ length: 4 }, () =>
          post(`/store/carts/${s.cartId}/complete`)
        ),
        ...Array.from({ length: 4 }, () => start(s.cartId)),
      ])
      expect(hook.status).toBe(200)
      for (const r of rest) expect(r.status).not.toBe(500)
      await waitFor(
        async () => (await ordersForCart(container, s.cartId)).length > 0,
        { timeoutMs: 60_000 }
      )
      expect(await settledOrderCount([s.cartId])).toBe(1)
      const order = await orderFor(s.cartId)
      const pays = order.payment_collections.flatMap((pc: any) => pc.payments)
      expect(pays).toHaveLength(1)
      expect(pays[0].captures).toHaveLength(1)
      expect(cents(order.total)).toBe(stripe.mustGet(s.csId).amount_total)
      // No second Stripe session was opened for the completed cart.
      const open = [...stripe.sessions.values()].filter(
        (cs) => cs.status === "open"
      )
      expect(open).toHaveLength(0)
      // A start after completion is refused, never a new session.
      const late = await start(s.cartId)
      expect(late.status).toBeGreaterThanOrEqual(400)
      expect(late.status).toBeLessThan(500)
      expect(stripe.sessions.size).toBe(1)
    })

    it("double submit: a restarted checkout expires the old session; a forged paid event for it makes no second order", async () => {
      // A shopper edits the cart after start and starts again. The old
      // Checkout Session is expired at Stripe (it can no longer be paid);
      // a paid event for it racing the real one makes no order and opens a
      // payment_uncertain exception for that session (B171-01).
      const cartId = await readyCart(SKU, 1)
      const first = await started(cartId)
      const edit = await post(`/store/carts/${cartId}/line-items`, {
        variant_id: (await variant(SKU)).id,
        quantity: 1,
      })
      expect(edit.status).toBe(200)
      const second = await started(cartId)
      expect(second.csId).not.toBe(first.csId)
      expect(stripe.mustGet(first.csId).status).toBe("expired")
      const evs = [first.csId, second.csId].map((id) =>
        signedEvent(
          "checkout.session.completed",
          // The expired one stands for a forged or slipped-through payment.
          stripe.markPaid(id, { slipThroughExpired: id === first.csId })
        )
      )
      const res = await Promise.all(
        evs.map((ev) => deliver(ev.payload, ev.header))
      )
      for (const r of res) expect(r.status).toBe(200)
      await waitFor(
        async () => (await ordersForCart(container, cartId)).length > 0,
        { timeoutMs: 60_000 }
      )
      expect(await settledOrderCount([cartId])).toBe(1)
      const order = await orderFor(cartId)
      // The order is the current cart (2 units) at what its session charged.
      expect(cents(order.total)).toBe(stripe.mustGet(second.csId).amount_total)
      expect(
        order.items.reduce((n: number, it: any) => n + Number(it.quantity), 0)
      ).toBe(2)
      const pays = order.payment_collections.flatMap((pc: any) => pc.payments)
      expect(pays).toHaveLength(1)
      expect(
        logs.some(
          (l) =>
            l.includes("payment.session_gone") &&
            l.includes(evs[0].payload.match(/"id":"(evt_[^"]+)"/)![1])
        )
      ).toBe(true)
      const knex = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      expect(
        await knex("ops_exception").where({
          subject_id: first.psId,
          kind: "payment_uncertain",
          status: "open",
        })
      ).toHaveLength(1)
      // IR-W2-231 M1: the cart's order came from the OTHER session, so the
      // charge on the replaced one is a second payment, never "reconciled":
      // the operator gets exactly one alert for it.
      const alerts = () =>
        memoryOutbox.filter(
          (m) =>
            m.template === "ops-payment-unreconciled" &&
            m.text.includes(first.psId)
        )
      await waitFor(async () => alerts().length > 0, { timeoutMs: 60_000 })
      await sleep(1500)
      expect(alerts()).toHaveLength(1)
      expect(
        memoryOutbox.filter(
          (m) =>
            m.template === "ops-payment-unreconciled" &&
            m.text.includes(second.psId)
        )
      ).toHaveLength(0)
    })

    it("capture vs cart edit: an edit racing the paid webhook never yields an order that differs from the charge", async () => {
      const N = 6
      const carts = await Promise.all(
        Array.from({ length: N }, () => readyCart(SKU, 1))
      )
      const sessions = []
      for (const c of carts) sessions.push(await started(c))
      const { id: variantId } = await variant(SKU)
      const before = await stock(SKU)
      const editStatuses: [number, unknown][] = []

      await Promise.all(
        sessions.map(async (s, i) => {
          const ev = signedEvent(
            "checkout.session.completed",
            stripe.markPaid(s.csId)
          )
          // Edit first, at the same time, or just after the webhook.
          const editLater = async () => {
            await sleep([0, 5, 20][i % 3])
            return post(`/store/carts/${s.cartId}/line-items`, {
              variant_id: variantId,
              quantity: 2,
            })
          }
          const [hook, editRes] = await Promise.all([
            deliver(ev.payload, ev.header),
            editLater(),
          ])
          expect(hook.status).toBe(200)
          editStatuses.push([editRes.status, editRes.data?.code])
        })
      )
      const ids = sessions.map((s) => s.cartId)
      await waitFor(
        async () =>
          (
            await Promise.all(ids.map((c) => ordersForCart(container, c)))
          ).every((l) => l.length > 0),
        { timeoutMs: 60_000 }
      ).catch(() => undefined)
      await settledOrderCount(ids)

      let ordered = 0
      for (const s of sessions) {
        const order = await orderFor(s.cartId)
        const charged = stripe.mustGet(s.csId).amount_total
        if (order) {
          ordered++
          expect(cents(order.total)).toBe(charged)
          const qty = order.items.reduce(
            (n: number, it: any) => n + Number(it.quantity),
            0
          )
          expect(qty).toBe(1)
          const pays = order.payment_collections.flatMap(
            (pc: any) => pc.payments
          )
          expect(pays).toHaveLength(1)
          expect(cents(pays[0].amount)).toBe(charged)
        } else {
          // Charged but the cart changed: held for a human, never silent.
          const state = await statusNow(s.orderRef, s.token)
          expect(state).toBe("needs_attention")
        }
      }
      // Stock: only the orders hold reservations; at most one unit each.
      const after = await stock(SKU)
      expect(after.reserved - before.reserved).toBe(ordered)
      // Stripe shows every session paid before the edit lands, so each edit
      // is refused (409 payment_pending) and every paid cart becomes its order.
      expect(editStatuses).toEqual(
        Array.from({ length: N }, () => [409, "payment_pending"])
      )
      expect(ordered).toBe(N)
      expect(
        logs.filter((l) => l.includes("cart.edit_refused_payment_pending"))
      ).toHaveLength(N)
    })

    it("edit vs confirm (IR-W2-114 M1): the shopper pays between the guard's read and the edit; the edit is refused and the paid cart becomes its order", async () => {
      const cartId = await readyCart(SKU, 1)
      const s = await started(cartId)
      const charged = stripe.mustGet(s.csId).amount_total
      // Deterministic race: Stripe answers the guard's read with `open`, and
      // the shopper completes payment right after that answer.
      stripe.afterNextRetrieve = (id) => {
        stripe.markPaid(id)
      }
      const edit = await post(`/store/carts/${cartId}/line-items`, {
        variant_id: (await variant(SKU)).id,
        quantity: 2,
      })
      expect([edit.status, edit.data?.code]).toEqual([409, "payment_pending"])
      // The cart is still what was charged.
      const cart = await sessionOf(cartId)
      expect(
        cart.items.reduce((n: number, it: any) => n + Number(it.quantity), 0)
      ).toBe(1)
      expect(cents(cart.total)).toBe(charged)
      const ev = signedEvent(
        "checkout.session.completed",
        stripe.mustGet(s.csId)
      )
      expect((await deliver(ev.payload, ev.header)).status).toBe(200)
      await waitFor(
        async () => (await ordersForCart(container, cartId)).length > 0,
        { timeoutMs: 60_000 }
      )
      expect(await settledOrderCount([cartId])).toBe(1)
      const order = await orderFor(cartId)
      expect(cents(order.total)).toBe(charged)
      expect(await statusNow(s.orderRef, s.token)).not.toBe("needs_attention")
      expect(
        logs.some((l) => l.includes("cart.edit_refused_payment_pending"))
      ).toBe(true)
    })

    it("expire-first (B126-05): an edit after checkout start expires the open session before it lands; the restart opens a new one", async () => {
      const cartId = await readyCart(SKU, 1)
      const first = await started(cartId)
      // An e-mail-only change: the amount stays, the session still goes.
      const upd = await post(`/store/carts/${cartId}`, { email: nextEmail() })
      expect(upd.status).toBe(200)
      expect(stripe.mustGet(first.csId).status).toBe("expired")
      // A late pay attempt on the old session is impossible at Stripe now;
      // the next start hands out a new, open session at the same amount.
      const second = await started(cartId)
      expect(second.csId).not.toBe(first.csId)
      expect(stripe.mustGet(second.csId).status).toBe("open")
      expect(stripe.mustGet(second.csId).amount_total).toBe(
        stripe.mustGet(first.csId).amount_total
      )
      expect(
        logs.some(
          (l) =>
            l.includes("cart.edit_expired_open_session") &&
            l.includes(first.csId)
        )
      ).toBe(true)
    })

    it("slow Stripe never holds the guest e-mail lock (IR-W2-114 L2)", async () => {
      const slowCart = await readyCart(SKU, 1)
      await started(slowCart)
      const otherCart = await readyCart(SKU, 1)
      const email = nextEmail()
      // The guard's Stripe read takes longer than the lock wait (3 s).
      stripe.beforeNextRetrieve = async () => {
        await sleep(4_500)
      }
      const [slow, other] = await Promise.all([
        post(`/store/carts/${slowCart}`, { email }),
        sleep(500).then(() => post(`/store/carts/${otherCart}`, { email })),
      ])
      expect(slow.status).toBe(200)
      expect([other.status, other.data?.code]).toEqual([200, undefined])
    })

    it("promotion usage limit: parallel checkouts never pay a promotion beyond its limit (B158-05)", async () => {
      const { createPromotionsWorkflow } =
        await import("@medusajs/medusa/core-flows")
      const code = `RACE${Date.now()}`
      await createPromotionsWorkflow(container).run({
        input: {
          promotionsData: [
            {
              code,
              type: "standard",
              status: "active",
              limit: 2,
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
      const N = 6
      const carts = await Promise.all(
        Array.from({ length: N }, () => readyCart(SKU, 1))
      )
      const applied = await Promise.all(
        carts.map((c) =>
          post(`/store/carts/${c}/promotions`, { promo_codes: [code] })
        )
      )
      const withPromo = carts.filter((_, i) => applied[i].status === 200)
      for (const r of applied) expect(r.status).not.toBe(500)
      if (withPromo.length === 0) {
        // The demo channel refuses promotions (store price floor): nothing
        // to race. Record why instead of passing silently.
        expect(applied[0].data.code).toBe("below_store_price")
        return
      }
      // All starts race. Start counts the carts already holding the code in a
      // live checkout under a lock per code (B158-05): exactly `limit` start,
      // the rest are refused before payment.
      const started = await Promise.all(withPromo.map((c) => start(c)))
      const refusedAtStart = started.filter((r) => r.status !== 200)
      for (const r of refusedAtStart)
        expect([r.status, r.data?.code]).toEqual([
          409,
          "promotion_limit_reached",
        ])
      const sessions = []
      for (const [i, c] of withPromo.entries()) {
        const res = started[i]
        if (res.status !== 200) continue
        const cart = await sessionOf(c)
        sessions.push({
          cartId: c,
          orderRef: res.data.order_ref as string,
          token: res.data.access_token as string,
          csId: cart.payment_collection.payment_sessions[0].data
            .checkout_session_id as string,
        })
      }
      const res = await Promise.all(
        sessions.map((s) => {
          const ev = signedEvent(
            "checkout.session.completed",
            stripe.markPaid(s.csId)
          )
          return deliver(ev.payload, ev.header)
        })
      )
      for (const r of res) expect(r.status).toBe(200)
      await settledOrderCount(sessions.map((s) => s.cartId))

      const [promotion] = await container
        .resolve(Modules.PROMOTION)
        .listPromotions({ code })
      // The limit holds: no paid overrun, so decision F1's honour path (limit
      // raised, ops alert; promotion-overrun.unit.spec.ts) is not needed here.
      const used = Number(promotion.used ?? 0)
      expect(used).toBeLessThanOrEqual(2)
      expect(Number(promotion.limit)).toBe(2)

      let discounted = 0
      let refused = 0
      for (const s of sessions) {
        const order = await orderFor(s.cartId)
        if (order) {
          expect(cents(order.total)).toBe(stripe.mustGet(s.csId).amount_total)
          if (Number(order.discount_total) > 0) discounted++
        } else {
          // Paid with a discount the promotion could no longer give: held
          // for a human (refund or honour), never a silent loss.
          const state = await statusNow(s.orderRef, s.token)
          expect(state).toBe("needs_attention")
          expect((await accessRecord(s.cartId)).attention_reason).toBe(
            "unreconciled"
          )
          refused++
        }
      }
      expect(discounted).toBe(used)
      expect(discounted + refused).toBe(sessions.length)
      expect(refused).toBe(0)
      expect(sessions.length).toBe(2)
      // The race is real: more carts tried to start than the limit allowed.
      expect(withPromo.length).toBeGreaterThan(2)
      expect(refusedAtStart.length).toBe(withPromo.length - 2)
    })

    it("last units across carts of different sizes: reserved never exceeds stocked", async () => {
      // Earlier tests' orders still hold reservations: 3 units free.
      const base = (await stock(SKU)).reserved
      await setStock(SKU, base + 3)
      const sizes = [1, 2, 3, 1, 2, 1]
      const carts = await Promise.all(sizes.map((q) => readyCart(SKU, q)))
      const results = await Promise.all(carts.map(start))
      for (const r of results) expect([200, 409]).toContain(r.status)
      const startedIdx = results
        .map((r, i) => (r.status === 200 ? i : -1))
        .filter((i) => i >= 0)
      const evs = []
      for (const i of startedIdx) {
        const cart = await sessionOf(carts[i])
        const csId =
          cart.payment_collection.payment_sessions[0].data.checkout_session_id
        evs.push(
          signedEvent("checkout.session.completed", stripe.markPaid(csId))
        )
      }
      await Promise.all(evs.map((ev) => deliver(ev.payload, ev.header)))
      const paidCarts = startedIdx.map((i) => carts[i])
      await settledOrderCount(paidCarts)
      let sold = 0
      for (const c of paidCarts) {
        const order = await orderFor(c)
        if (order) {
          sold += order.items.reduce(
            (n: number, it: any) => n + Number(it.quantity),
            0
          )
        }
      }
      const after = await stock(SKU)
      expect(sold).toBeLessThanOrEqual(3)
      expect(after.reserved).toBeLessThanOrEqual(after.stocked)
      expect(after.reserved - base).toBe(sold)
    })

    it("B171-03: 3 paid carts race for 1 unit: 2 end refund-required, one open payment_uncertain exception per lost cart", async () => {
      const base = (await stock(SKU)).reserved
      // Three carts open sessions while stock is plentiful, then the stock
      // drops to one unit before the paid webhooks arrive (a stock correction
      // or a sale elsewhere): Stripe took the money for all three.
      await setStock(SKU, base + 3)
      const carts = await Promise.all([1, 2, 3].map(() => readyCart(SKU, 1)))
      const sessions = []
      for (const c of carts) sessions.push(await started(c))
      await setStock(SKU, base + 1)
      const res = await Promise.all(
        sessions.map((s) => {
          const ev = signedEvent(
            "checkout.session.completed",
            stripe.markPaid(s.csId)
          )
          return deliver(ev.payload, ev.header)
        })
      )
      for (const r of res) expect(r.status).toBe(200)
      await settledOrderCount(carts)

      const lost: typeof sessions = []
      let won = 0
      for (const s of sessions) {
        if (await orderFor(s.cartId)) won++
        else lost.push(s)
      }
      expect(won).toBe(1)
      expect(lost).toHaveLength(2)
      for (const s of lost) {
        expect(await statusNow(s.orderRef, s.token)).toBe("needs_attention")
        expect((await accessRecord(s.cartId)).attention_reason).toBe(
          "unreconciled"
        )
      }

      // The detection job raises the alert and the exception per payment
      // session (threshold 0 as after the real waiting time).
      const previous = process.env.PAYMENT_UNRECONCILED_MINUTES
      process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
      try {
        await detectUnreconciledPayments(container, Date.now() + 60_000)
      } finally {
        if (previous === undefined)
          delete process.env.PAYMENT_UNRECONCILED_MINUTES
        else process.env.PAYMENT_UNRECONCILED_MINUTES = previous
      }
      const stores = container.resolve("store_launch") as any
      const storeId =
        (await stores.findStoreByChannel(seed.sales_channel_id))?.id ??
        seed.sales_channel_id
      const ops = container.resolve("ops_exception") as any
      const lostCarts = new Set(lost.map((s) => s.cartId))
      // The event subscribers open them asynchronously: wait for both.
      const mine = (await waitFor(async () => {
        const { exceptions } = await ops.list({ store_id: storeId })
        const found = exceptions.filter(
          (e: any) =>
            e.kind === "payment_uncertain" &&
            e.reason_code === "payment_unreconciled" &&
            e.status === "open" &&
            lostCarts.has(e.evidence?.cart_id)
        )
        return found.length >= 2 ? found : undefined
      })) as any[]
      expect(mine).toHaveLength(2)
      expect(new Set(mine.map((e: any) => e.evidence.cart_id)).size).toBe(2)
      expect(new Set(mine.map((e: any) => e.dedupe_key)).size).toBe(2)
    })
  },
})
