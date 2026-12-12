import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import type OrderAccessModuleService from "../../src/modules/order-access/service"

/**
 * E2E fixture only (AG-016-04): creates one synthetic order for a store in
 * process, so browser journeys can exercise customer self-service without a
 * Stripe checkout. `paid=1` adds a captured, unrefunded payment (Medusa's
 * system provider), which the paid-order cancel rule must refuse. Prints one
 * line `E2E_ORDER={"id","display_id","email","order_ref","token","lines":[{id,quantity}]}`.
 * Lives under integration-tests/, so it is not part of the backend build, and
 * runs only with AC_E2E_FIXTURES=1 outside production.
 *
 *   medusa exec ./integration-tests/fixtures/e2e-self-service-orders.ts <channel_id> <email> <paid 0|1>
 */
const ID = /^[A-Za-z0-9_]{1,128}$/
const EMAIL = /^[^\s@]{1,64}@example\.test$/

export default async function e2eSelfServiceOrders({
  container,
  args,
}: ExecArgs) {
  if (
    process.env.AC_E2E_FIXTURES !== "1" ||
    process.env.NODE_ENV === "production"
  )
    throw new Error(
      "e2e-self-service-orders runs only with AC_E2E_FIXTURES=1 outside production"
    )
  // medusa exec may hand numeric arguments over as numbers.
  const [channel, email, paidArg] = (args ?? []).map(String)
  const paid = paidArg
  if (
    !ID.test(channel ?? "") ||
    !EMAIL.test(email ?? "") ||
    !/^[01]$/.test(paid ?? "")
  )
    throw new Error("usage: <channel_id> <name@example.test> <paid 0|1>")
  const order = await container.resolve(Modules.ORDER).createOrders({
    currency_code: "eur",
    sales_channel_id: channel,
    email,
    items: [
      { title: "Demo-Notizbuch", quantity: 2, unit_price: 1000 },
      { title: "Demo-Stift", quantity: 1, unit_price: 500 },
    ],
  })
  if (paid === "1") {
    const payments = container.resolve(Modules.PAYMENT)
    const [pc] = await payments.createPaymentCollections([
      { currency_code: "eur", amount: 2500 },
    ])
    await container.resolve(ContainerRegistrationKeys.LINK).create({
      [Modules.ORDER]: { order_id: order.id },
      [Modules.PAYMENT]: { payment_collection_id: pc.id },
    })
    const session = await payments.createPaymentSession(pc.id, {
      provider_id: "pp_system_default",
      amount: 2500,
      currency_code: "eur",
      data: {},
    })
    const payment = (await payments.authorizePaymentSession(session.id, {}))!
    await payments.capturePayment({ payment_id: payment.id, amount: 2500 })
  }
  // The order status link: a cart linked to the order, and its access token.
  const cart = await container
    .resolve(Modules.CART)
    .createCarts({ currency_code: "eur", sales_channel_id: channel })
  await container.resolve(ContainerRegistrationKeys.LINK).create({
    [Modules.ORDER]: { order_id: order.id },
    [Modules.CART]: { cart_id: cart.id },
  })
  const access = await container
    .resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
    .issueAccess(cart.id)
  const { data } = await container
    .resolve(ContainerRegistrationKeys.QUERY)
    .graph({
      entity: "order",
      fields: ["id", "display_id", "email", "items.id", "items.quantity"],
      filters: { id: order.id },
    })
  const o = data[0] as any
  console.log(
    "E2E_ORDER=" +
      JSON.stringify({
        id: o.id,
        display_id: Number(o.display_id),
        email: o.email,
        order_ref: access.order_ref,
        token: access.access_token,
        lines: o.items.map((i: any) => ({
          id: i.id,
          quantity: Number(i.quantity?.numeric ?? i.quantity),
        })),
      })
  )
}
