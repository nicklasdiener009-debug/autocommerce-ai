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
import {
  advanceReturn,
  createRefund,
} from "../../src/workflows/post-purchase/flows"
import { resolveOrderPayments } from "../../src/workflows/post-purchase/sources"

/**
 * B169-08: the customer's return journey end to end over HTTP. The customer
 * side (return request, order status page) goes through the store routes; the
 * admin steps (authorise with an allow decision, supplier RMA, receipt,
 * refund) use the module service, as the admin routes only add governance;
 * transitions and refunds go through the flows the admin routes call
 * (B171-11: closing a received return creates its refund there).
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
    const advance = (
      id: string,
      to: "in_transit" | "received" | "closed" | "cancelled",
      extra = {}
    ) =>
      advanceReturn(container, {
        return_request_id: id,
        store_id: store,
        to,
        reason_code: "update",
        actor: ADMIN,
        ...extra,
      })
    const refundFor = (return_request_id: string, amount_minor: number) =>
      createRefund(container, {
        store_id: store,
        order_id: order.id,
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

    // FINDING (B169-08), fixed by B171-11 (DEC return-close-refund): closing
    // a received return creates its refund through the capped refund path.
    it("closing a return leaves exactly one refund linked to it", async () => {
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
    })

    describe("B171-11: closing a received return refunds it through the capped path", () => {
      const refunds = async (id: string) =>
        (
          await pg().raw(
            `select id, amount_minor, status, reason_code from refund_request where return_request_id = ? order by created_at`,
            [id]
          )
        ).rows as { id: string; amount_minor: string; status: string }[]
      const exceptions = async (id: string) =>
        (
          await pg().raw(
            `select kind, reason_code, retry_eligible from ops_exception where subject_id = ? and deleted_at is null`,
            [id]
          )
        ).rows
      const receivedReturn = async (
        lines?: unknown,
        reason_code = "changed_mind"
      ) => {
        const res = await post({
          order: proof(),
          reason_code,
          ...(lines ? { lines } : {}),
        })
        expect(res.status).toBe(202)
        const id = res.data.return_request_id as string
        await authorise(id)
        await advance(id, "in_transit", { supplier_return_ref: `RMA-${id}` })
        await advance(id, "received", { evidence_ref: `scan:${id}` })
        return id
      }

      it("partial then the rest: each close refunds its own unit, the same amount each", async () => {
        const unit = [{ order_line_id: order.lines[0], quantity: 1 }]
        const a = await receivedReturn(unit)
        expect((await advance(a, "closed")).status).toBe("closed")
        const b = await receivedReturn(unit, "damaged")
        expect(b).not.toBe(a)
        expect((await advance(b, "closed")).status).toBe("closed")
        const [ra] = await refunds(a)
        const [rb] = await refunds(b)
        expect(ra).toMatchObject({
          status: "requested",
          reason_code: "customer_return",
        })
        expect(Number(ra.amount_minor)).toBeGreaterThan(0)
        expect(Number(ra.amount_minor)).toBe(Number(rb.amount_minor))
        const s = (await status()).data
        expect(s.returns.map((r: any) => [r.step, r.refund])).toEqual([
          ["completed", "processing"],
          ["completed", "processing"],
        ])
      })

      it("a return that never came back (cancelled) stays refund-free", async () => {
        const id = (await post({ order: proof(), reason_code: "damaged" })).data
          .return_request_id as string
        await authorise(id)
        expect((await advance(id, "cancelled")).status).toBe("cancelled")
        expect(await refunds(id)).toHaveLength(0)
      })

      it("double close: the second is refused and there is still one refund", async () => {
        const id = await receivedReturn()
        await advance(id, "closed")
        await expect(advance(id, "closed")).rejects.toMatchObject({
          code: "invalid_state",
        })
        expect(await refunds(id)).toHaveLength(1)
        expect(await exceptions(id)).toHaveLength(0)
      })

      it("concurrent closes: exactly one succeeds and one refund exists", async () => {
        const id = await receivedReturn()
        const out = await Promise.allSettled([
          advance(id, "closed"),
          advance(id, "closed"),
        ])
        expect(out.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        expect(
          out
            .filter((r): r is PromiseRejectedResult => r.status === "rejected")
            .map((r) => r.reason.code)
        ).toEqual(["invalid_state"])
        expect(await refunds(id)).toHaveLength(1)
        expect(await exceptions(id)).toHaveLength(0)
      })

      it("refund path failing: nothing closes, one retry-eligible ops exception, a later retry refunds once", async () => {
        const id = await receivedReturn()
        // A goodwill refund took the whole capture: no room for the return.
        const facts = await resolveOrderPayments(container).read(order.id)
        const goodwill = await createRefund(container, {
          store_id: store,
          order_id: order.id,
          amount_minor: facts!.payments[0].captured_minor,
          currency: "eur",
          reason_code: "goodwill",
          idempotency_key: `goodwill-${id}`,
          actor: ADMIN,
        })
        for (let i = 0; i < 2; i++)
          await expect(advance(id, "closed")).rejects.toMatchObject({
            code: "refund_exceeds_captured",
          })
        expect((await pp().getReturn(id, store)).status).toBe("received")
        expect(await refunds(id)).toHaveLength(0)
        expect(await exceptions(id)).toEqual([
          {
            kind: "refund_failed",
            reason_code: "return_close_refund_failed",
            retry_eligible: true,
          },
        ])
        // Operations cancel the goodwill refund; the retry closes with one refund.
        await pp().cancelRefund({
          refund_request_id: goodwill.refund.id,
          store_id: store,
          reason_code: "ops_fix",
          actor: ADMIN,
        })
        expect((await advance(id, "closed")).status).toBe("closed")
        expect(await refunds(id)).toHaveLength(1)
      })
    })
  },
})
