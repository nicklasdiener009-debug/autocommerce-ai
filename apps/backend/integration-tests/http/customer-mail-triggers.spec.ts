import { asValue } from "@medusajs/framework/awilix"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { createLinkedFulfillment, createPaidOrder } from "./helpers/paid-order"
import {
  RecordingExceptionPort,
  EXCEPTION_PORT_KEY,
} from "../../src/lib/ops/exception-port"
import {
  GOVERNANCE_PORT_KEY,
  type Authorization,
  type AuthorizeRequest,
} from "../../src/lib/ops/governance-port"
import { AC_NOTIFICATIONS_MODULE } from "../../src/modules/notifications"
import { dispatchDeps } from "../../src/modules/notifications/container"
import { runDueDispatches } from "../../src/modules/notifications/dispatch"
import {
  memoryOutbox,
  resetOutbox,
} from "../../src/modules/notifications/providers/email/memory-outbox"
import {
  ORDER_CANCELLED,
  ORDER_SHIPPED,
  REFUND_ISSUED,
  RETURN_APPROVED,
  RETURN_REJECTED,
  RETURN_RECEIVED,
} from "../../src/modules/notifications/templates/customer"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch/setup"
import type { StripeRefundExecutor } from "../../src/modules/stripe-checkout/refund"
import {
  ORDER_PAYMENT_FACTS_KEY,
  REFUND_EXECUTOR_KEY,
  medusaOrderPayments,
} from "../../src/workflows/post-purchase/sources"

/**
 * AG-013-14: HTTP specs for the customer mail triggers of AG-013-12 with the
 * real modules and routes on the mock (memory) outbox: shipped, paid-order
 * cancel, refund succeeded and return state changes. Each sends once, a
 * replayed event sends nothing, a store pause defers, and another store's
 * data never appears. Payments are SIMULATED (Medusa system provider); the
 * Stripe refund boundary is a scripted executor; no live transport.
 */

applyTestEnv()
process.env.MAIL_TRANSPORT = "memory"
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "100000"
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
jest.setTimeout(240 * 1000)

const PP = "/admin/ac/post-purchase"
const STORES = { A: "sc_cmt_store_a", B: "sc_cmt_store_b" } as const

const executor: StripeRefundExecutor = {
  async create(req) {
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
} as StripeRefundExecutor

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    const profiles: Record<"A" | "B", string> = { A: "", B: "" }
    let keyN = 0
    const ok = { validateStatus: () => true }
    const key = () => `cmt-key-${Date.now()}-${++keyN}`
    const post = (p: string, b: unknown) =>
      api.post(`${PP}${p}`, b, { ...ok, ...admin })
    const bus = () => container.resolve(Modules.EVENT_BUS) as any
    const mailTo = (template: string) =>
      memoryOutbox.filter((m) => m.template === template)
    const notifications = () =>
      container.resolve(AC_NOTIFICATIONS_MODULE) as any
    const dispatches = async (template?: string) =>
      ((await notifications().listNotificationDispatches({})) as any[]).filter(
        (d) => !template || d.template === template
      )
    const settle = async (n = 14) => {
      for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 150))
    }

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "mail-triggers@example.test" })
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
      await container.resolve(Modules.SALES_CHANNEL).createSalesChannels([
        { id: STORES.A, name: "Mail triggers A" },
        { id: STORES.B, name: "Mail triggers B" },
      ] as never)
      const launch = container.resolve(STORE_LAUNCH_MODULE) as any
      for (const s of ["A", "B"] as const) {
        const { store } = await launch.insertStoreProfile({
          sales_channel_id: STORES[s],
          publishable_key_id: `apk_cmt_${s}`,
          price_list_id: `pl_cmt_${s}`,
          market: "nl",
          locales: ["nl-NL"],
          storefront_url: `https://shop-${s.toLowerCase()}.example.test`,
        })
        profiles[s] = store.id
      }
      // The real governance service keeps pauses and isPaused; only the
      // action decisions of the refund and return flows are scripted to allow.
      const realGovernance = container.resolve(GOVERNANCE_PORT_KEY) as any
      const allowAll = Object.create(realGovernance)
      allowAll.authorize = async (
        _req: AuthorizeRequest
      ): Promise<Authorization> => ({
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
        providers: ["pp_system_default"],
      })
      container.register(
        ORDER_PAYMENT_FACTS_KEY,
        asValue({
          read: async (id: string) => {
            const f = await medusa.read(id)
            if (!f) return f
            return {
              ...f,
              payments: f.payments.map((p) => ({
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

    async function pause(store: "A" | "B") {
      const gov = container.resolve("governance") as any
      const actor = { type: "admin", id: `user_cmt_pause_${store}` }
      const input = {
        scope: "store",
        target: profiles[store],
        reason: "incident",
      }
      await gov.setPause(input, actor)
      return () => gov.liftPause({ ...input, reason: "resolved" }, actor)
    }
    async function dueNow(subjectId: string) {
      const row = (await dispatches()).find((d) => d.subject_id === subjectId)
      expect(row).toMatchObject({
        status: "retry",
        last_error: "paused",
        attempts: 0,
      })
      await notifications().updateNotificationDispatches({
        id: row.id,
        next_attempt_at: new Date(Date.now() - 1000),
      })
    }

    /** Refund request created and executed through the real routes. */
    async function refundSucceeded(
      store: "A" | "B",
      email: string,
      amount = 1250
    ) {
      const o = await createPaidOrder(container, STORES[store], { email })
      const created = await post("/refunds", {
        store_id: STORES[store],
        order_id: o.order_id,
        amount_minor: amount,
        currency: "eur",
        reason_code: "damaged",
        idempotency_key: key(),
      })
      expect(created.status).toBe(201)
      const id = created.data.refund.id as string
      const ex = await post(`/refunds/${id}/execute`, {
        store_id: STORES[store],
      })
      expect(ex.data.refund.status).toBe("succeeded")
      return { id, ...o }
    }

    async function returnRequest(store: "A" | "B", email: string) {
      const o = await createPaidOrder(container, STORES[store], { email })
      const r = await post("/returns", {
        store_id: STORES[store],
        order_id: o.order_id,
        lines: [{ order_line_id: o.line_id, quantity: 1 }],
        reason_code: "damaged",
        idempotency_key: key(),
      })
      expect(r.status).toBe(201)
      return { id: r.data.return_request.id as string, ...o }
    }
    const decide = (id: string, store: "A" | "B", decision: string) =>
      post(`/returns/${id}/decide`, {
        store_id: STORES[store],
        decision,
        reason_code: "checked",
      })
    const transition = (id: string, store: "A" | "B", to: string, extra = {}) =>
      post(`/returns/${id}/transition`, {
        store_id: STORES[store],
        to,
        reason_code: "update",
        ...extra,
      })

    it("shipped: one mail to the buyer of a paid order; a replayed event sends nothing", async () => {
      const o = await createPaidOrder(container, STORES.A, {
        email: "ship-a@example.test",
        asStripeCheckout: true,
      })
      const ful = await createLinkedFulfillment(container, o.order_id)
      await bus().emit({ name: "shipment.created", data: { id: ful } })
      await settle()
      const sent = mailTo(ORDER_SHIPPED)
      expect(sent).toHaveLength(1)
      expect(sent[0].to).toBe("ship-a@example.test")
      await bus().emit({ name: "shipment.created", data: { id: ful } })
      await bus().emit({
        name: "shipment.created",
        data: { id: ful, no_notification: true },
      })
      await settle()
      expect(mailTo(ORDER_SHIPPED)).toHaveLength(1)
      expect((await dispatches(ORDER_SHIPPED)).map((d) => d.status)).toEqual([
        "sent",
      ])
    })

    it("shipped: an unpaid (non stripe-checkout) order sends nothing; a store pause defers, lifted it sends once", async () => {
      const unpaid = await createPaidOrder(container, STORES.A, {
        email: "ship-unpaid@example.test",
      })
      const f0 = await createLinkedFulfillment(container, unpaid.order_id)
      await bus().emit({ name: "shipment.created", data: { id: f0 } })
      const o = await createPaidOrder(container, STORES.A, {
        email: "ship-pause@example.test",
        asStripeCheckout: true,
      })
      const f1 = await createLinkedFulfillment(container, o.order_id)
      const lift = await pause("A")
      try {
        await bus().emit({ name: "shipment.created", data: { id: f1 } })
        await settle()
        expect(mailTo(ORDER_SHIPPED)).toHaveLength(0)
        await dueNow(f1)
      } finally {
        await lift()
      }
      await runDueDispatches(dispatchDeps(container))
      const sent = mailTo(ORDER_SHIPPED)
      expect(sent.map((m) => m.to)).toEqual(["ship-pause@example.test"])
    })

    it("cancel: only a paid order mails; a replay sends once; store B's pause does not block store A", async () => {
      const paid = await createPaidOrder(container, STORES.A, {
        email: "cancel-a@example.test",
        asStripeCheckout: true,
      })
      const unpaid = await createPaidOrder(container, STORES.A, {
        email: "cancel-unpaid@example.test",
      })
      const lift = await pause("B")
      try {
        for (const id of [paid.order_id, unpaid.order_id, paid.order_id])
          await bus().emit({ name: "order.canceled", data: { id } })
        await settle()
      } finally {
        await lift()
      }
      const sent = mailTo(ORDER_CANCELLED)
      expect(sent.map((m) => m.to)).toEqual(["cancel-a@example.test"])
      expect(
        (await dispatches(ORDER_CANCELLED)).filter((d) => d.status === "sent")
      ).toHaveLength(1)
    })

    it("cancel: a store pause defers the mail without using attempts", async () => {
      const o = await createPaidOrder(container, STORES.B, {
        email: "cancel-pause@example.test",
        asStripeCheckout: true,
      })
      const lift = await pause("B")
      try {
        await bus().emit({ name: "order.canceled", data: { id: o.order_id } })
        await settle()
        expect(mailTo(ORDER_CANCELLED)).toHaveLength(0)
        await dueNow(o.order_id)
      } finally {
        await lift()
      }
      await runDueDispatches(dispatchDeps(container))
      expect(mailTo(ORDER_CANCELLED)).toHaveLength(1)
    })

    it("refund succeeded: one mail with the real amount; replays send nothing; another store's id never mails", async () => {
      const a = await refundSucceeded("A", "refund-a@example.test")
      await settle()
      const sent = mailTo(REFUND_ISSUED)
      expect(sent).toHaveLength(1)
      expect(sent[0].to).toBe("refund-a@example.test")
      expect(sent[0].text).toContain("12,50")
      // Replays: same event, and the flow's own re-execute.
      const event = { store_id: STORES.A, refund_request_id: a.id }
      await bus().emit({ name: "ac.refund.succeeded", data: event })
      await post(`/refunds/${a.id}/execute`, { store_id: STORES.A })
      await settle()
      expect(mailTo(REFUND_ISSUED)).toHaveLength(1)
      // Cross store: A's refund id announced under store B's scope finds nothing.
      await bus().emit({
        name: "ac.refund.succeeded",
        data: { store_id: STORES.B, refund_request_id: a.id },
      })
      await settle()
      expect(mailTo(REFUND_ISSUED)).toHaveLength(1)
      expect(
        (await dispatches(REFUND_ISSUED)).find(
          (d) => d.subject_id === `${STORES.B}:${a.id}`
        )?.status ?? "none"
      ).not.toBe("sent")
      // Store B's own refund mails only its buyer and never mentions store A's data.
      const b = await refundSucceeded("B", "refund-b@example.test", 700)
      await settle()
      const all = mailTo(REFUND_ISSUED)
      expect(all.map((m) => m.to).sort()).toEqual([
        "refund-a@example.test",
        "refund-b@example.test",
      ])
      const mailB = all.find((m) => m.to === "refund-b@example.test")!
      for (const leak of [
        "refund-a@example.test",
        a.order_id,
        "shop-a.example.test",
      ])
        expect(`${mailB.text}${mailB.html}${mailB.subject}`).not.toContain(leak)
      expect(b.id).not.toBe(a.id)
    })

    it("refund succeeded: a store pause defers it; lifted, the job sends it once", async () => {
      const lift = await pause("A")
      let refund: { id: string }
      try {
        refund = await refundSucceeded("A", "refund-pause@example.test")
        await settle()
        expect(mailTo(REFUND_ISSUED)).toHaveLength(0)
        await dueNow(`${STORES.A}:${refund.id}`)
      } finally {
        await lift()
      }
      await runDueDispatches(dispatchDeps(container))
      await runDueDispatches(dispatchDeps(container))
      expect(mailTo(REFUND_ISSUED).map((m) => m.to)).toEqual([
        "refund-pause@example.test",
      ])
    })

    it("return approved, received and rejected: one mail each; replays and the wrong state send nothing; cross store never mails", async () => {
      const ok1 = await returnRequest("A", "return-a@example.test")
      expect(
        (await decide(ok1.id, "A", "authorise")).data.return_request.status
      ).toBe("authorised")
      await settle()
      expect(mailTo(RETURN_APPROVED).map((m) => m.to)).toEqual([
        "return-a@example.test",
      ])
      expect(
        (
          await transition(ok1.id, "A", "in_transit", {
            supplier_return_ref: "RMA-1",
          })
        ).data.return_request.status
      ).toBe("in_transit")
      expect(
        (await transition(ok1.id, "A", "received", { evidence_ref: "scan:1" }))
          .data.return_request.status
      ).toBe("received")
      await settle()
      expect(mailTo(RETURN_RECEIVED).map((m) => m.to)).toEqual([
        "return-a@example.test",
      ])
      // Replays of both state events.
      for (const status of ["authorised", "received", "authorised"])
        await bus().emit({
          name: "ac.return.state_changed",
          data: { store_id: STORES.A, return_request_id: ok1.id, status },
        })
      await settle()
      expect(mailTo(RETURN_APPROVED)).toHaveLength(1)
      expect(mailTo(RETURN_RECEIVED)).toHaveLength(1)
      // A state with no template (in_transit) and a rejected claim on a received return send nothing new.
      await bus().emit({
        name: "ac.return.state_changed",
        data: {
          store_id: STORES.A,
          return_request_id: ok1.id,
          status: "rejected",
        },
      })
      await settle()
      expect(mailTo(RETURN_REJECTED)).toHaveLength(0)
      // Cross store scope.
      await bus().emit({
        name: "ac.return.state_changed",
        data: {
          store_id: STORES.B,
          return_request_id: ok1.id,
          status: "authorised",
        },
      })
      await settle()
      expect(mailTo(RETURN_APPROVED)).toHaveLength(1)

      const rej = await returnRequest("B", "return-b@example.test")
      expect(
        (await decide(rej.id, "B", "reject")).data.return_request.status
      ).toBe("rejected")
      await settle()
      expect(mailTo(RETURN_REJECTED).map((m) => m.to)).toEqual([
        "return-b@example.test",
      ])
      expect(mailTo(RETURN_REJECTED)[0].text).not.toContain(
        "shop-a.example.test"
      )
    })

    it("return: a store pause defers the approval mail; lifted, it sends once", async () => {
      const r = await returnRequest("A", "return-pause@example.test")
      const lift = await pause("A")
      try {
        await decide(r.id, "A", "authorise")
        await settle()
        expect(mailTo(RETURN_APPROVED)).toHaveLength(0)
        await dueNow(`${STORES.A}:${r.id}`)
      } finally {
        await lift()
      }
      await runDueDispatches(dispatchDeps(container))
      await runDueDispatches(dispatchDeps(container))
      expect(mailTo(RETURN_APPROVED).map((m) => m.to)).toEqual([
        "return-pause@example.test",
      ])
    })
  },
})
