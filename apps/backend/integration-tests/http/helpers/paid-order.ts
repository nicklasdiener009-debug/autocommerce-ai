import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../src/lib/checkout/constants"

/**
 * Reusable paid-order fixture for HTTP specs (AG-013-14).
 *
 * A real Medusa order of a sales channel with one line and a captured payment
 * made with Medusa's built-in system provider (`pp_system_default`: SIMULATED
 * customer payment, real Medusa payment data). `asStripeCheckout` relabels the
 * stored payment's provider to the stripe-checkout provider id, which is what
 * the customer-mail "paid order" rule checks (the real path only the verified
 * webhook produces); it changes the stored row only, no Stripe call is made.
 */
export type PaidOrderOptions = {
  email?: string
  capture?: number
  asStripeCheckout?: boolean
  countryCode?: string
}

let seq = 0

export async function createPaidOrder(
  container: MedusaContainer,
  salesChannelId: string,
  opts: PaidOrderOptions = {}
): Promise<{ order_id: string; line_id: string; email: string }> {
  const capture = opts.capture ?? 50
  const email = opts.email ?? `paid-order-${Date.now()}-${++seq}@example.test`
  const country = opts.countryCode ?? "nl"
  const orders = container.resolve(Modules.ORDER) as any
  const order: { id: string } = await orders.createOrders({
    currency_code: "eur",
    sales_channel_id: salesChannelId,
    email,
    items: [{ title: "Synthetic item", quantity: 2, unit_price: capture / 2 }],
    shipping_address: { country_code: country },
    billing_address: { country_code: country },
  })
  const payments = container.resolve(Modules.PAYMENT)
  const [pc] = await payments.createPaymentCollections([
    { currency_code: "eur", amount: capture },
  ])
  await container.resolve(ContainerRegistrationKeys.LINK).create({
    [Modules.ORDER]: { order_id: order.id },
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
  if (opts.asStripeCheckout) {
    const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
    await pg.raw(`update payment set provider_id = ? where id = ?`, [
      STRIPE_CHECKOUT_PROVIDER_ID,
      payment.id,
    ])
    // The collection reads "completed" once captured in full.
    await pg.raw(
      `update payment_collection set status = 'completed' where id = ?`,
      [pc.id]
    )
  }
  const full = await orders.retrieveOrder(order.id, { relations: ["items"] })
  return { order_id: order.id, line_id: full.items[0].id, email }
}

/** A Medusa fulfillment linked to the order (real fulfillment module, manual provider). */
export async function createLinkedFulfillment(
  container: MedusaContainer,
  orderId: string
): Promise<string> {
  const fulfillment = await (
    container.resolve(Modules.FULFILLMENT) as any
  ).createFulfillment({
    location_id: "sloc_ag013_14",
    provider_id: "manual_manual",
    delivery_address: { country_code: "nl", address_1: "Teststraat 1" },
    items: [],
    labels: [],
    order: {},
    data: {},
  })
  await container.resolve(ContainerRegistrationKeys.LINK).create({
    [Modules.ORDER]: { order_id: orderId },
    [Modules.FULFILLMENT]: { fulfillment_id: fulfillment.id },
  })
  return fulfillment.id
}
