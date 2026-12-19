import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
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
import { AC_NOTIFICATIONS_MODULE } from "../../src/modules/notifications"
import { dispatchDeps } from "../../src/modules/notifications/container"
import { detectUnreconciledPayments } from "../../src/modules/notifications/detection"
import { runDueDispatches } from "../../src/modules/notifications/dispatch"
import {
  failNextSends,
  memoryOutbox,
  resetOutbox,
} from "../../src/modules/notifications/providers/email/memory-outbox"

/**
 * Guest order emails (docs/architecture/order-notifications.md section 8).
 * Real Postgres and Redis, the real webhook path with locally signed events
 * (FIXTURE Stripe), Medusa's Notification Module with the ac-email provider
 * on its in-memory test transport.
 */

applyTestEnv()
process.env.MAIL_TRANSPORT = "memory"
process.env.NOTIFY_OPERATOR_EMAIL = "ops@example.com"
jest.setTimeout(180 * 1000)

const OPERATOR = "ops@example.com"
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
    let seed: SeedResult
    let container: MedusaContainer
    const logs: string[] = []
    const ok = { validateStatus: () => true }
    const headers = () => ({ "x-publishable-api-key": seed.publishable_key })
    const get = (path: string, extra: Record<string, string> = {}) =>
      api.get(path, { ...ok, headers: { ...headers(), ...extra } })
    const post = (path: string, body: unknown = {}) =>
      api.post(path, body, { ...ok, headers: headers() })
    const deliver = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
    const query = () =>
      container.resolve(ContainerRegistrationKeys.QUERY) as any
    const dispatches = async () =>
      (
        container.resolve(AC_NOTIFICATIONS_MODULE) as any
      ).listNotificationDispatches({})
    const customerMail = () =>
      memoryOutbox.filter((m) => m.template === "order-confirmation")

    async function variantId(sku: string) {
      const { data } = await query().graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku },
      })
      return data[0].id as string
    }

    async function startedCart(
      market: "nl" | "de" = "nl",
      sku = "DEMO-MUG-STD"
    ) {
      const created = await post("/store/carts", {
        region_id: seed.region_ids[market],
        locale: market === "de" ? "de-DE" : "nl-NL",
      })
      expect(created.status).toBe(200)
      const cartId = created.data.cart.id as string
      expect(
        (
          await post(`/store/carts/${cartId}/line-items`, {
            variant_id: await variantId(sku),
            quantity: 2,
          })
        ).status
      ).toBe(200)
      const address = market === "de" ? DE_ADDRESS : NL_ADDRESS
      expect(
        (
          await post(`/store/carts/${cartId}`, {
            email: TEST_EMAIL,
            shipping_address: address,
            billing_address: address,
          })
        ).status
      ).toBe(200)
      const opts = await get(`/store/shipping-options?cart_id=${cartId}`)
      expect(
        (
          await post(`/store/carts/${cartId}/shipping-methods`, {
            option_id: opts.data.shipping_options[0].id,
          })
        ).status
      ).toBe(200)
      const res = await post(`/store/ac/checkout/${cartId}/start`)
      expect(res.status).toBe(200)
      const { data } = await query().graph({
        entity: "cart",
        fields: [
          "payment_collection.payment_sessions.data",
          "payment_collection.payment_sessions.id",
        ],
        filters: { id: cartId },
      })
      const ps = data[0].payment_collection.payment_sessions[0]
      return {
        cartId,
        orderRef: res.data.order_ref as string,
        token: res.data.access_token as string,
        psId: ps.id as string,
        csId: ps.data.checkout_session_id as string,
      }
    }

    async function pay(s: { csId: string }) {
      const session = stripe.markPaid(s.csId)
      return signedEvent("checkout.session.completed", session)
    }

    async function orderId(cartId: string) {
      const rows = await waitFor(async () => {
        const r = await ordersForCart(container, cartId)
        return r.length ? r : null
      })
      return rows[0].order_id as string
    }

    const status = (s: { orderRef: string; token: string }) =>
      get(`/store/ac/orders/${s.orderRef}/status`, {
        "x-ac-order-token": s.token,
      })

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as any
      for (const level of ["info", "warn", "error", "debug"]) {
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
      resetOutbox()
      logs.length = 0
    })

    it("a verified paid order sends exactly one NL confirmation, despite duplicate deliveries and events", async () => {
      const s = await startedCart("nl")
      const ev = await pay(s)
      const results = await Promise.all(
        Array.from({ length: 4 }, () => deliver(ev.payload, ev.header))
      )
      expect(results.every((r) => r.status === 200)).toBe(true)
      const id = await orderId(s.cartId)
      await waitFor(async () => customerMail().length > 0)

      // A repeated order.placed event (e.g. an event-bus retry) sends nothing.
      const bus = container.resolve(Modules.EVENT_BUS) as any
      await bus.emit({ name: "order.placed", data: { id } })
      await new Promise((r) => setTimeout(r, 2000))

      const mails = customerMail()
      expect(mails).toHaveLength(1)
      const m = mails[0]
      expect(m.to).toBe(TEST_EMAIL)
      expect(m.subject).toMatch(/^\[TEST\] Bevestiging van je bestelling #\d+$/)
      expect(m.text).toContain("Status: Betaald")
      expect(m.text).toMatch(/2 x €\s12,95 = €\s25,90/)
      expect(m.text).toMatch(/Totaal: €\s30,85/)
      // No address, no access token, no order_ref in the email.
      expect(m.text).not.toContain("Teststraat")
      expect(m.text).not.toContain(s.token)
      expect(m.text).not.toContain(s.orderRef)

      const rows = (await dispatches()).filter((d: any) => d.subject_id === id)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        template: "order-confirmation",
        status: "sent",
        attempts: 1,
      })
      expect(rows[0].external_id).toBe(m.messageId)
      expect(logs.some((l) => l.includes("notification.duplicate"))).toBe(true)
      // Logs carry identifiers only.
      const ours = logs.filter((l) => l.includes("[notifications]")).join("\n")
      expect(ours).not.toContain(TEST_EMAIL)
    })

    it("DE orders get the German template", async () => {
      const s = await startedCart("de")
      const ev = await pay(s)
      expect((await deliver(ev.payload, ev.header)).status).toBe(200)
      await orderId(s.cartId)
      await waitFor(async () => customerMail().length > 0)
      expect(customerMail()[0].subject).toMatch(
        /^\[TEST\] Bestätigung deiner Bestellung #\d+$/
      )
      expect(customerMail()[0].text).toContain("Status: Bezahlt")
    })

    it("the success URL and status polling alone send nothing", async () => {
      const s = await startedCart("nl")
      // The storefront success page only polls the status route.
      stripe.markPaid(s.csId)
      for (let i = 0; i < 3; i++) {
        expect((await status(s)).status).toBe(200)
      }
      await new Promise((r) => setTimeout(r, 2000))
      expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
      expect(memoryOutbox).toHaveLength(0)
    })

    it("failed and expired payments send no confirmation", async () => {
      const a = await startedCart("nl")
      const failed = signedEvent(
        "checkout.session.async_payment_failed",
        stripe.markAsyncFailed(a.csId)
      )
      expect((await deliver(failed.payload, failed.header)).status).toBe(200)
      const b = await startedCart("nl")
      stripe.markExpired(b.csId)
      const expired = signedEvent(
        "checkout.session.expired",
        stripe.mustGet(b.csId)
      )
      expect((await deliver(expired.payload, expired.header)).status).toBe(200)
      await new Promise((r) => setTimeout(r, 2000))
      expect(memoryOutbox).toHaveLength(0)
    })

    it("a provider outage leaves the order paid; the retry job delivers it later, once", async () => {
      failNextSends(1, "ECONNREFUSED")
      const s = await startedCart("nl")
      const ev = await pay(s)
      expect((await deliver(ev.payload, ev.header)).status).toBe(200)
      const id = await orderId(s.cartId)
      const row = await waitFor(async () => {
        const r = (await dispatches()).find((d: any) => d.subject_id === id)
        return r?.status === "retry" ? r : null
      })
      expect(row.last_error).toBe("ECONNREFUSED")
      expect(customerMail()).toHaveLength(0)
      // The order is unaffected.
      await waitFor(async () => (await status(s)).data.state === "paid")

      // Not due yet: the job does nothing.
      await runDueDispatches(dispatchDeps(container))
      expect(customerMail()).toHaveLength(0)

      // Delayed delivery: make it due and run the job twice.
      const svc = container.resolve(AC_NOTIFICATIONS_MODULE) as any
      await svc.updateNotificationDispatches({
        id: row.id,
        next_attempt_at: new Date(Date.now() - 1000),
      })
      await runDueDispatches(dispatchDeps(container))
      await runDueDispatches(dispatchDeps(container))
      expect(customerMail()).toHaveLength(1)
      const [after] = await svc.listNotificationDispatches({ id: row.id })
      expect(after).toMatchObject({
        status: "sent",
        attempts: 2,
        last_error: null,
      })
      expect((await status(s)).data.state).toBe("paid")
      expect(logs.some((l) => l.includes("notification.retry_scheduled"))).toBe(
        true
      )
    })

    it("a customer_messages pause holds the confirmation without using attempts; lifted, the job sends it once (AG-015-09)", async () => {
      const gov = container.resolve("governance") as any
      const admin = { type: "admin", id: "user_pause_test" }
      // Another domain's pause does not stop customer messages.
      await gov.setPause({ scope: "publication", reason: "incident" }, admin)
      await gov.setPause(
        { scope: "customer_messages", reason: "incident" },
        admin
      )
      try {
        const s = await startedCart("nl")
        const ev = await pay(s)
        expect((await deliver(ev.payload, ev.header)).status).toBe(200)
        const id = await orderId(s.cartId)
        const row = await waitFor(async () => {
          const r = (await dispatches()).find((d: any) => d.subject_id === id)
          return r?.status === "retry" ? r : null
        })
        expect(row).toMatchObject({ last_error: "paused", attempts: 0 })
        expect(customerMail()).toHaveLength(0)
        expect(logs.some((l) => l.includes("notification.paused"))).toBe(true)
        // The order itself is unaffected.
        await waitFor(async () => (await status(s)).data.state === "paid")

        // Still paused when due again: deferred again, no attempt used.
        const svc = container.resolve(AC_NOTIFICATIONS_MODULE) as any
        const due = () =>
          svc.updateNotificationDispatches({
            id: row.id,
            next_attempt_at: new Date(Date.now() - 1000),
          })
        await due()
        expect(await runDueDispatches(dispatchDeps(container))).toMatchObject({
          paused: 1,
          sent: 0,
        })
        expect(customerMail()).toHaveLength(0)

        await gov.liftPause(
          { scope: "customer_messages", reason: "resolved" },
          admin
        )
        // The pause cache lives at most pause_cache_ms (default 1 s).
        await new Promise((r) => setTimeout(r, 1100))
        await due()
        await runDueDispatches(dispatchDeps(container))
        await runDueDispatches(dispatchDeps(container))
        expect(customerMail()).toHaveLength(1)
        const [after] = await svc.listNotificationDispatches({ id: row.id })
        expect(after).toMatchObject({ status: "sent", attempts: 1 })
      } finally {
        for (const scope of ["customer_messages", "publication"])
          await gov.liftPause({ scope, reason: "cleanup" }, admin)
      }
    })

    it("a confirmation held by a pause for over 72 h is dropped with an ops exception; deferral needs the lease (IR-W2-55 L2, L3)", async () => {
      const gov = container.resolve("governance") as any
      const admin = { type: "admin", id: "user_pause_test" }
      await gov.setPause(
        { scope: "customer_messages", reason: "incident" },
        admin
      )
      try {
        const s = await startedCart("nl")
        const ev = await pay(s)
        expect((await deliver(ev.payload, ev.header)).status).toBe(200)
        const id = await orderId(s.cartId)
        const row = await waitFor(async () => {
          const r = (await dispatches()).find((d: any) => d.subject_id === id)
          return r?.status === "retry" ? r : null
        })
        const svc = container.resolve(AC_NOTIFICATIONS_MODULE) as any
        // Deferral is conditional on the lease: a row nobody holds, or a
        // stale attempt number, changes nothing.
        expect(await svc.markDeferred(row.id, 1, "paused", new Date())).toBe(
          false
        )
        await svc.updateNotificationDispatches({
          id: row.id,
          next_attempt_at: new Date(Date.now() - 1000),
        })
        const claimed = await svc.claim(row.id, 120)
        expect(claimed.attempts).toBe(1)
        expect(await svc.markDeferred(row.id, 0, "paused", new Date())).toBe(
          false
        )
        expect(
          await svc.markDeferred(
            row.id,
            1,
            "paused",
            new Date(Date.now() - 1000)
          )
        ).toBe(true)
        const [back] = await svc.listNotificationDispatches({ id: row.id })
        expect(back).toMatchObject({ status: "retry", attempts: 0 })

        // Recorded 73 h ago and still paused: dropped, never sent late.
        const knex = container.resolve(
          ContainerRegistrationKeys.PG_CONNECTION
        ) as any
        await knex("ac_notification_dispatch")
          .where({ id: row.id })
          .update({ created_at: new Date(Date.now() - 73 * 3600 * 1000) })
        expect(await runDueDispatches(dispatchDeps(container))).toMatchObject({
          skipped: 1,
          sent: 0,
        })
        const [after] = await svc.listNotificationDispatches({ id: row.id })
        expect(after).toMatchObject({
          status: "skipped",
          last_error: "paused_expired",
        })
        const opened = await knex("ops_exception").where({
          subject_id: row.id,
        })
        expect(opened).toEqual([
          expect.objectContaining({
            kind: "governance_denied",
            reason_code: "customer_message_paused_expired",
            order_id: id,
            subject_type: "notification_dispatch",
          }),
        ])
        expect(JSON.stringify(opened[0].evidence)).not.toContain(TEST_EMAIL)

        // Lifting the pause later does not send it.
        await gov.liftPause(
          { scope: "customer_messages", reason: "resolved" },
          admin
        )
        await new Promise((r) => setTimeout(r, 1100))
        await runDueDispatches(dispatchDeps(container))
        expect(customerMail()).toHaveLength(0)
      } finally {
        await gov.liftPause(
          { scope: "customer_messages", reason: "cleanup" },
          admin
        )
      }
    })

    it("a crash mid-send (Medusa record left pending) is delivered after the lease, once (AG7-01)", async () => {
      failNextSends(1, "ECONNREFUSED")
      const s = await startedCart("nl")
      const ev = await pay(s)
      expect((await deliver(ev.payload, ev.header)).status).toBe(200)
      const id = await orderId(s.cartId)
      const row = await waitFor(async () => {
        const r = (await dispatches()).find((d: any) => d.subject_id === id)
        return r?.status === "retry" ? r : null
      })
      // Simulate a sender that crashed inside the provider call: our row is
      // still `sending` with an expired lease, and Medusa's notification
      // record for that attempt is still `pending`.
      const svc = container.resolve(AC_NOTIFICATIONS_MODULE) as any
      await svc.updateNotificationDispatches({
        id: row.id,
        status: "sending",
        locked_until: new Date(Date.now() - 1000),
      })
      const notifications = container.resolve(Modules.NOTIFICATION) as any
      const [medusaRecord] = await notifications.listNotifications({
        idempotency_key: `order-confirmation:${id}:1`,
      })
      expect(medusaRecord).toBeDefined()
      await notifications.updateNotifications({
        id: medusaRecord.id,
        status: "pending",
      })

      await runDueDispatches(dispatchDeps(container))
      await runDueDispatches(dispatchDeps(container))
      expect(customerMail()).toHaveLength(1)
      const [after] = await svc.listNotificationDispatches({ id: row.id })
      expect(after).toMatchObject({ status: "sent", attempts: 2 })
      expect(after.external_id).toBe(customerMail()[0].messageId)
    })

    // B171-01 (F2 of reports-0915/B159-10-chaos.md): a paid Checkout Session
    // whose Medusa payment session was deleted (a reprice or refresh replaced
    // it) can never become an order. It must never end in silence.
    async function openPaymentExceptions(psId: string) {
      const knex = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      return knex("ops_exception").where({
        subject_type: "payment_session",
        subject_id: psId,
        kind: "payment_uncertain",
        status: "open",
      })
    }
    const unreconciledAlerts = (psId: string) =>
      memoryOutbox.filter(
        (m) =>
          m.template === "ops-payment-unreconciled" && m.text.includes(psId)
      )

    it("a paid event for a session the reprice path deleted opens one exception and one alert, never silence", async () => {
      const { deletePaymentSessionsWorkflow } =
        await import("@medusajs/medusa/core-flows")
      const s = await startedCart("nl")
      // The same call repriceCart makes (it expires the Checkout Session).
      await deletePaymentSessionsWorkflow(container).run({
        input: { ids: [s.psId] },
      })
      expect(stripe.mustGet(s.csId).status).toBe("expired")
      // Like Stripe, the fixture can no longer pay an expired session.
      expect(() => stripe.markPaid(s.csId)).toThrow(/expired/)
      // Stripe still delivers a signed paid event for it (defence in depth:
      // e.g. Stripe completed the payment as the expiry was sent).
      const paid = {
        ...stripe.mustGet(s.csId),
        status: "complete" as const,
        payment_status: "paid" as const,
      }
      const ev = signedEvent("checkout.session.completed", paid)
      const results = await Promise.all(
        Array.from({ length: 3 }, () => deliver(ev.payload, ev.header))
      )
      expect(results.every((r) => r.status === 200)).toBe(true)

      const opened = await openPaymentExceptions(s.psId)
      expect(opened).toEqual([
        expect.objectContaining({
          reason_code: "payment_unreconciled",
          severity: "high",
          recommended_action: "complete_order_or_refund",
        }),
      ])
      expect(opened[0].evidence).toMatchObject({
        payment_session_id: s.psId,
        cart_id: s.cartId,
      })
      expect(JSON.stringify(opened[0].evidence)).not.toContain(TEST_EMAIL)
      await waitFor(async () => unreconciledAlerts(s.psId).length > 0)
      // A later redelivery (new event id) and the detection job add nothing.
      const again = signedEvent("checkout.session.completed", paid)
      expect((await deliver(again.payload, again.header)).status).toBe(200)
      await new Promise((r) => setTimeout(r, 1500))
      expect(await openPaymentExceptions(s.psId)).toHaveLength(1)
      expect(unreconciledAlerts(s.psId)).toHaveLength(1)
      expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
      expect(
        logs.some(
          (l) => l.includes("payment.session_gone") && l.includes(s.psId)
        )
      ).toBe(true)
      // Medusa's payment workflow never ran on the deleted session.
      expect(logs.some((l) => l.includes("was not found"))).toBe(false)
      // The status page shows the cart needs attention, not "pending".
      expect((await status(s)).data.state).toBe("needs_attention")
    })

    it("a session deleted after the webhook passed the pre-check is still found by the detection job", async () => {
      const s = await startedCart("nl")
      stripe.markPaid(s.csId)
      // Simulates the worker race: the row disappears after Stripe took the
      // money but before Medusa's payment workflow authorized it.
      const knex = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      await knex("payment_session")
        .where({ id: s.psId })
        .update({ deleted_at: new Date() })
      const previous = process.env.PAYMENT_UNRECONCILED_MINUTES
      process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
      try {
        const later = Date.now() + 6 * 60_000
        expect(await detectUnreconciledPayments(container, later)).toContain(
          s.psId
        )
        expect(
          await detectUnreconciledPayments(container, later)
        ).not.toContain(s.psId)
      } finally {
        if (previous === undefined) {
          delete process.env.PAYMENT_UNRECONCILED_MINUTES
        } else {
          process.env.PAYMENT_UNRECONCILED_MINUTES = previous
        }
      }
      expect(await openPaymentExceptions(s.psId)).toHaveLength(1)
      await waitFor(async () => unreconciledAlerts(s.psId).length > 0)
      expect(unreconciledAlerts(s.psId)).toHaveLength(1)
    })

    // Last: it sets the demo mug's stock to 0.
    it("a captured payment without an order raises one operator alert, without customer data", async () => {
      const s = await startedCart("nl")
      const inventory = container.resolve(Modules.INVENTORY)
      const { data } = await query().graph({
        entity: "product_variant",
        fields: ["inventory_items.inventory_item_id"],
        filters: { sku: "DEMO-MUG-STD" },
      })
      await inventory.updateInventoryLevels([
        {
          inventory_item_id: (data[0] as any).inventory_items[0]
            .inventory_item_id,
          location_id: seed.stock_location_id,
          stocked_quantity: 0,
        },
      ])
      const ev = await pay(s)
      expect((await deliver(ev.payload, ev.header)).status).toBe(200)
      await new Promise((r) => setTimeout(r, 4000))
      expect(await ordersForCart(container, s.cartId)).toHaveLength(0)

      // Within the threshold: nothing.
      expect(await detectUnreconciledPayments(container)).toEqual([])

      const previous = process.env.PAYMENT_UNRECONCILED_MINUTES
      process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
      // The first run saw a recent capture and re-checks it after 5 minutes.
      const later = Date.now() + 6 * 60_000
      try {
        expect(await detectUnreconciledPayments(container, later)).toEqual([
          s.psId,
        ])
        // Again, and through the event: still one alert.
        expect(await detectUnreconciledPayments(container, later)).toEqual([])
        const bus = container.resolve(Modules.EVENT_BUS) as any
        await bus.emit({
          name: "ac.payment.unreconciled",
          data: { cart_id: s.cartId, payment_session_id: s.psId },
        })
        await new Promise((r) => setTimeout(r, 1500))
      } finally {
        if (previous === undefined) {
          delete process.env.PAYMENT_UNRECONCILED_MINUTES
        } else {
          process.env.PAYMENT_UNRECONCILED_MINUTES = previous
        }
      }
      const alerts = memoryOutbox.filter(
        (m) => m.template === "ops-payment-unreconciled"
      )
      expect(alerts).toHaveLength(1)
      expect(alerts[0].to).toBe(OPERATOR)
      expect(alerts[0].text).toContain(s.psId)
      expect(alerts[0].text).toContain(s.cartId)
      expect(alerts[0].text).not.toContain(TEST_EMAIL)
      expect(alerts[0].text).not.toContain("Teststraat")
      expect(alerts[0].text).not.toContain("Klant")
      expect(customerMail()).toHaveLength(0)
      const line = logs.find(
        (l) =>
          l.includes("payment.unreconciled") && l.includes("[notifications]")
      )
      expect(line).toContain(s.psId)
      expect(line).not.toContain(TEST_EMAIL)
    })
  },
})
