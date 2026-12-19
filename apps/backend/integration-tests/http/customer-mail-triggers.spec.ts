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
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SUPPLIER_MODULE } from "../../src/modules/supplier"
import { acmeTestSupplier } from "../../src/lib/supplier/connectors/examples/acme-test"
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

    // ----- B169-09: return instructions and rejection text --------------------------
    const RETURN_SUPPLIER = "ret-instr"
    const returnInfo = {
      name: "Retour Warehouse BV",
      address_line1: "Magazijnweg 7",
      postal_code: "1000 AA",
      city: "Amsterdam",
      country_code: "NL",
      note: "Mark the parcel with the order number",
    }

    async function supplierFor(orderId: string, lineId: string, info?: object) {
      const sup = container.resolve(SUPPLIER_MODULE) as any
      const {
        status,
        health,
        last_attempted_sync_at,
        last_successful_sync_at,
        ...input
      } = acmeTestSupplier("https://api.acme.example.test")
      void [status, health, last_attempted_sync_at, last_successful_sync_at]
      const id = `${RETURN_SUPPLIER}-${++keyN}`
      const secret = `SUPPLIER_${id.toUpperCase().replace(/-/g, "_")}__API_KEY`
      process.env[secret] = "zqw9"
      await sup.createSupplier({
        ...input,
        id,
        auth: {
          method: "api_key_header",
          header: "X-Api-Key",
          secret_ref: secret,
        },
        ...(info ? { return_info: info } : {}),
      })
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      const soId = `suporder_${id}`
      await pg.raw(
        `insert into supplier_order (id, order_id, store_id, supplier_id, connector_id, connector_kind, status, idempotency_key, currency, destination_country, expected_cost_minor)
         values (?, ?, ?, ?, 'conn', 'simulation', 'accepted', ?, 'eur', 'NL', 1000)`,
        [soId, orderId, STORES.A, id, `idem-${id}`]
      )
      await pg.raw(
        `insert into supplier_order_item (id, supplier_order_id, order_line_id, variant_id, supplier_variant_ref, quantity, expected_cost_minor)
         values (?, ?, ?, 'var', 'ref', 1, 1000)`,
        [`soitem_${id}`, soId, lineId]
      )
      return id
    }
    const exceptionsFor = async (returnId: string) =>
      (
        container.resolve(EXCEPTION_PORT_KEY) as RecordingExceptionPort
      ).opened.filter((e) => e.subject_id === returnId)

    it("return approved: the mail carries the supplier's return address and no exception opens", async () => {
      const r = await returnRequest("A", "return-addr@example.test")
      await supplierFor(r.order_id, r.line_id, returnInfo)
      await decide(r.id, "A", "authorise")
      await settle()
      const mail = mailTo(RETURN_APPROVED)
      expect(mail).toHaveLength(1)
      expect(mail[0].text).toContain("Retour Warehouse BV")
      expect(mail[0].text).toContain("Magazijnweg 7")
      expect(mail[0].text).toContain("1000 AA Amsterdam")
      expect(await exceptionsFor(r.id)).toHaveLength(0)
      // A replay sends nothing more.
      await bus().emit({
        name: "ac.return.state_changed",
        data: {
          store_id: STORES.A,
          return_request_id: r.id,
          status: "authorised",
        },
      })
      await settle()
      expect(mailTo(RETURN_APPROVED)).toHaveLength(1)
    })

    it("return approved without a supplier address: still authorised, mail says steps follow, one exception (also on replay)", async () => {
      const r = await returnRequest("A", "return-noaddr@example.test")
      await supplierFor(r.order_id, r.line_id)
      const d = await decide(r.id, "A", "authorise")
      expect(d.data.return_request.status).toBe("authorised")
      await settle()
      const mail = mailTo(RETURN_APPROVED)
      expect(mail).toHaveLength(1)
      expect(mail[0].text).toContain("apart")
      expect(mail[0].text).not.toContain("Magazijnweg")
      const ex = await exceptionsFor(r.id)
      expect(ex).toHaveLength(1)
      expect(ex[0]).toMatchObject({
        reason_code: "return_instructions_missing",
        subject_type: "return_request",
      })
      await bus().emit({
        name: "ac.return.state_changed",
        data: {
          store_id: STORES.A,
          return_request_id: r.id,
          status: "authorised",
        },
      })
      await settle()
      expect(mailTo(RETURN_APPROVED)).toHaveLength(1)
      expect(await exceptionsFor(r.id)).toHaveLength(1)
    })

    it("return rejected: a known reason code reads as neutral text, an internal code or note never appears", async () => {
      const a = await returnRequest("A", "return-rej1@example.test")
      await post(`/returns/${a.id}/decide`, {
        store_id: STORES.A,
        decision: "reject",
        reason_code: "outside_window",
      })
      const b = await returnRequest("A", "return-rej2@example.test")
      await post(`/returns/${b.id}/decide`, {
        store_id: STORES.A,
        decision: "reject",
        reason_code: "suspected_fraud_ring",
      })
      await settle()
      const mails = mailTo(RETURN_REJECTED)
      const to = (e: string) => mails.find((m) => m.to === e)!
      expect(to("return-rej1@example.test").text).toContain(
        "De retourtermijn is verstreken."
      )
      expect(to("return-rej2@example.test").text).not.toMatch(
        /suspected|fraud|Reden/
      )
    })
  },
})
