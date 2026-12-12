import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"

/**
 * Regression for finding F-01 (AG-015-F01, phase A business simulation): an
 * admin cancel of an order with captured, unrefunded payment is refused with
 * 409 refund_required and opens one cancellation_conflict exception; the
 * order and its capture stay as they were. Payments use Medusa's system
 * provider (SIMULATED customer money, no Stripe, no network).
 */

applyTestEnv()
process.env.EXCEPTIONS_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(240 * 1000)

const STORE = "sc_paid_cancel_store"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const get = (p: string) => api.get(p, { ...ok, ...admin })
    const post = (p: string, b: unknown = {}) =>
      api.post(p, b, { ...ok, ...admin })

    beforeEach(async () => {
      container = getContainer()
      const users = container.resolve(Modules.USER)
      const [user] = await users.listUsers({
        email: "paid-cancel@example.test",
      })
      const u =
        user ?? (await users.createUsers({ email: "paid-cancel@example.test" }))
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: u.id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: u.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
    })

    async function order(capture?: number, refunds: number[] = []) {
      const o = await container
        .resolve(Modules.ORDER)
        .createOrders({ currency_code: "eur", sales_channel_id: STORE })
      if (capture === undefined) return o.id
      const payments = container.resolve(Modules.PAYMENT)
      const [pc] = await payments.createPaymentCollections([
        { currency_code: "eur", amount: capture },
      ])
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: o.id },
        [Modules.PAYMENT]: { payment_collection_id: pc.id },
      })
      const session = await payments.createPaymentSession(pc.id, {
        provider_id: "pp_system_default",
        amount: capture,
        currency_code: "eur",
        data: {},
      })
      const payment = (await payments.authorizePaymentSession(session.id, {}))!
      await payments.capturePayment({ payment_id: payment.id, amount: capture })
      for (const r of refunds)
        await payments.refundPayment({ payment_id: payment.id, amount: r })
      return o.id
    }

    async function state(order_id: string) {
      const { data } = await container
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({
          entity: "order",
          fields: [
            "status",
            "payment_collections.payments.captures.amount",
            "payment_collections.payments.refunds.amount",
          ],
          filters: { id: order_id },
        })
      const row = data[0] as any
      const pays = row.payment_collections.flatMap((pc: any) => pc.payments)
      return {
        status: row.status,
        captures: pays.flatMap((p: any) => p.captures ?? []).length,
        refunds: pays.flatMap((p: any) => p.refunds ?? []).length,
      }
    }

    const exceptionsOf = async (order_id: string) =>
      (
        await get(
          `/admin/ac/exceptions?store_id=${STORE}&order_id=${order_id}&limit=100`
        )
      ).data.exceptions as any[]

    it("refuses the cancel of a paid, unrefunded order with 409 and one exception", async () => {
      const id = await order(25.9)
      const first = await post(`/admin/orders/${id}/cancel`)
      expect(first.status).toBe(409)
      expect(first.data.code).toBe("refund_required")
      expect(await state(id)).toEqual({
        status: "pending",
        captures: 1,
        refunds: 0,
      })
      const open = await exceptionsOf(id)
      expect(open).toHaveLength(1)
      expect(open[0]).toMatchObject({
        kind: "cancellation_conflict",
        severity: "high",
        status: "open",
        reason_code: "refund_required",
        order_id: id,
      })
      expect(open[0].id).toBe(first.data.exception_id)
      expect(open[0].evidence).toMatchObject({
        currency: "eur",
        captured_minor: 2590,
        refunded_minor: 0,
        outstanding_minor: 2590,
      })

      // A repeat is refused again and points at the same open exception.
      const again = await post(`/admin/orders/${id}/cancel`)
      expect([again.status, again.data.exception_id]).toEqual([
        409,
        first.data.exception_id,
      ])
      expect(await exceptionsOf(id)).toHaveLength(1)
    })

    it("refuses a partly refunded order with the outstanding amount", async () => {
      const id = await order(25.9, [10])
      const r = await post(`/admin/orders/${id}/cancel`)
      expect([r.status, r.data.code]).toEqual([409, "refund_required"])
      const [ex] = await exceptionsOf(id)
      expect(ex.evidence).toMatchObject({
        captured_minor: 2590,
        refunded_minor: 1000,
        outstanding_minor: 1590,
      })
      expect((await state(id)).status).toBe("pending")
    })

    it("answers 401 to an unauthenticated cancel and opens no exception", async () => {
      const id = await order(25.9)
      const r = await api.post(`/admin/orders/${id}/cancel`, {}, ok)
      expect(r.status).toBe(401)
      expect(await exceptionsOf(id)).toHaveLength(0)
      expect((await state(id)).status).toBe("pending")
    })

    it("lets Medusa cancel a fully refunded order and an unpaid order", async () => {
      const refunded = await order(25.9, [25.9])
      const r1 = await post(`/admin/orders/${refunded}/cancel`)
      expect(r1.status).toBe(200)
      expect((await state(refunded)).status).toBe("canceled")
      expect(await exceptionsOf(refunded)).toHaveLength(0)

      const unpaid = await order()
      const r2 = await post(`/admin/orders/${unpaid}/cancel`)
      expect(r2.status).toBe(200)
      expect(await exceptionsOf(unpaid)).toHaveLength(0)
    })
  },
})
