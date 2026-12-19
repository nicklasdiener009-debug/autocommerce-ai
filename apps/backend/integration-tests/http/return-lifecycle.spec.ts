import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import type OrderAccessModuleService from "../../src/modules/order-access/service"
import { ORDER_OPS_MODULE } from "../../src/modules/order-ops"
import type { OrderOpsModuleService } from "../../src/modules/order-ops"
import { createPaidOrder } from "./helpers/paid-order"
import { POST_PURCHASE_MODULE } from "../../src/modules/post-purchase"

/**
 * B169-08: the customer's return journey end to end over HTTP. The customer
 * side (return request, order status page) goes through the store routes; the
 * admin steps (authorise with an allow decision, supplier RMA, receipt,
 * refund) use the module service, as the admin routes only add governance.
 * All data is synthetic.
 */

applyTestEnv()
process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "50"
process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
process.env.SUPPORT_ACK_TRANSPORT = "test"
process.env.TRUSTED_PROXY_HOPS = "1"
jest.setTimeout(240 * 1000)

const RETURN = "/store/ac/self-service/return-request"
const ADMIN = { type: "admin", id: "user_lifecycle" } as const

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let store = ""
    let key = ""
    let seq = 0
    let ipSeq = 0
    let order = {
      id: "",
      display_id: 0,
      ref: "",
      token: "",
      email: "",
      lines: [] as string[],
    }
    const ok = { validateStatus: () => true }
    const pp = () => container.resolve(POST_PURCHASE_MODULE) as any
    const pg = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
    const post = (body: unknown) =>
      api.post(RETURN, body, {
        ...ok,
        headers: {
          "x-publishable-api-key": key,
          "x-forwarded-for": `203.0.113.${(++ipSeq % 250) + 1}`,
        },
      })
    const proof = () => ({ display_id: order.display_id, email: order.email })
    const status = () =>
      api.get(`/store/ac/orders/${order.ref}/status`, {
        ...ok,
        headers: {
          "x-publishable-api-key": key,
          "x-ac-order-token": order.token,
        },
      })

    async function seedDeliveredOrder() {
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: store })
      const paid = await createPaidOrder(container, store, {
        email: `lifecycle${++seq}@example.test`,
        capture: 3000,
        asStripeCheckout: true,
      })
      const created = { id: paid.order_id }
      const email = paid.email
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: created.id },
        [Modules.CART]: { cart_id: cart.id },
      })
      const access = await container
        .resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
        .issueAccess(cart.id)
      const { data } = await container
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({
          entity: "order",
          fields: ["id", "display_id", "items.id"],
          filters: { id: created.id },
        })
      // Delivered: the order's operations row reads "fulfilled".
      await container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE).ensure({
        order_id: created.id,
        store_id: store,
        actor: { type: "system", id: "lifecycle_test" },
      })
      await pg().raw(
        `update order_ops set status = 'fulfilled' where order_id = ?`,
        [created.id]
      )
      return {
        id: created.id,
        display_id: Number(data[0].display_id),
        ref: access.order_ref,
        token: access.access_token,
        email,
        lines: ((data[0] as any).items as { id: string }[]).map((i) => i.id),
      }
    }

    beforeAll(async () => {
      container = getContainer()
      const [sc] = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Lifecycle" }])
      store = sc.id
      const { result } = await createApiKeysWorkflow(container).run({
        input: {
          api_keys: [
            { title: "lifecycle", type: "publishable", created_by: "" },
          ],
        },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: result[0].id, add: [store] },
      })
      key = result[0].token
    })

    beforeEach(async () => {
      process.env.RATE_LIMIT_PREFIX = `${TEST_ENV.RATE_LIMIT_PREFIX}:${++seq}`
      container = getContainer()
      order = await seedDeliveredOrder()
    })

    const authorise = (id: string) =>
      pp().decideReturn({
        return_request_id: id,
        store_id: store,
        decision: "authorise",
        reason_code: "checked",
        authorization: {
          decision: "allow",
          policy_version: "test-v1",
          approval_id: "apr_lifecycle",
        },
        actor: ADMIN,
      })
    const advance = (id: string, to: string, extra = {}) =>
      pp().advanceReturn({
        return_request_id: id,
        store_id: store,
        to,
        reason_code: "update",
        actor: ADMIN,
        ...extra,
      })
    const refundFor = (return_request_id: string, amount_minor: number) =>
      pp().createRefundRequest({
        store_id: store,
        order_id: order.id,
        payment: {
          payment_id: "pay_lifecycle",
          provider_id: "pp_system_default",
          provider_payment_ref: "pi_lifecycle",
          currency: "eur",
          captured_minor: 3_000,
          provider_refunded_minor: 0,
        },
        amount_minor,
        currency: "eur",
        reason_code: "customer_return",
        return_request_id,
        idempotency_key: `lifecycle-${return_request_id}`,
        actor: ADMIN,
      })

    it("walks paid, delivered, request, authorise, receive, refund and shows each step without an amount or date promise", async () => {
      const before = (await status()).data
      expect(before.actions.can_return).toBe(true)
      expect(before.returns).toEqual([])

      const r = await post({ order: proof(), reason_code: "damaged" })
      expect([r.status, r.data.status]).toEqual([202, "under_review"])
      const id = r.data.return_request_id as string
      // Every unit is now in an open return: the button goes away.
      let s = (await status()).data
      expect(s.actions.can_return).toBe(false)
      expect(s.returns).toMatchObject([{ step: "in_review", refund: "none" }])

      await authorise(id)
      s = (await status()).data
      expect(s.returns[0].step).toBe("approved")

      await advance(id, "in_transit", { supplier_return_ref: "RMA-1" })
      await advance(id, "received", { evidence_ref: "scan:1" })
      s = (await status()).data
      expect(s.returns[0]).toMatchObject({ step: "received", refund: "none" })

      const refund = await refundFor(id, 3_000)
      expect(refund.created).toBe(true)
      // The same request again is the same refund (exactly once).
      expect((await refundFor(id, 3_000)).refund.id).toBe(refund.refund.id)
      expect(
        Number(
          (
            await pg().raw(
              `select count(*)::int n from refund_request where return_request_id = ?`,
              [id]
            )
          ).rows[0].n
        )
      ).toBe(1)
      s = (await status()).data
      expect(s.returns[0].refund).toBe("processing")
      await pg().raw(
        `update refund_request set status = 'succeeded', succeeded_at = now() where id = ?`,
        [refund.refund.id]
      )
      await advance(id, "closed")
      s = (await status()).data
      expect(s.returns[0]).toMatchObject({
        step: "completed",
        refund: "refunded",
      })
      // No amount, no refund id, no promised date anywhere on the page data.
      const text = JSON.stringify(s.returns)
      expect(text).not.toContain(refund.refund.id)
      expect(text).not.toMatch(/amount|3000|30\.00|eta|estimated/i)
      // Closed units cannot be returned again.
      expect(s.actions.can_return).toBe(false)
    })

    it("keeps can_return while some unit is still free, and frees it again after a rejection", async () => {
      const first = await post({
        order: proof(),
        reason_code: "changed_mind",
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
      })
      expect(first.status).toBe(202)
      expect((await status()).data.actions.can_return).toBe(true)
      await pp().decideReturn({
        return_request_id: first.data.return_request_id,
        store_id: store,
        decision: "reject",
        reason_code: "outside_policy",
        actor: ADMIN,
      })
      const s = (await status()).data
      expect(s.returns[0].step).toBe("rejected")
      expect(s.actions.can_return).toBe(true)
    })

    // FINDING (B169-08): closing a return does not create a refund. A return
    // can be closed with no refund at all, and `closed` is the last step the
    // customer sees. Kept as a failing test until a decision on automatic
    // refund creation (admin-created today). Remove `.failing` when fixed.
    it.failing(
      "closing a return leaves exactly one refund linked to it",
      async () => {
        const id = (await post({ order: proof(), reason_code: "damaged" })).data
          .return_request_id as string
        await authorise(id)
        await advance(id, "in_transit", { supplier_return_ref: "RMA-2" })
        await advance(id, "received", { evidence_ref: "scan:2" })
        await advance(id, "closed")
        const n = Number(
          (
            await pg().raw(
              `select count(*)::int n from refund_request where return_request_id = ?`,
              [id]
            )
          ).rows[0].n
        )
        expect(n).toBe(1)
      }
    )
  },
})
