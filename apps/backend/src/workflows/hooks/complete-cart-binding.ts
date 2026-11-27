import { completeCartWorkflow } from "@medusajs/medusa/core-flows"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { ORDER_ACCESS_MODULE } from "../../modules/order-access"
import type OrderAccessModuleService from "../../modules/order-access/service"
import { formatLog } from "../../modules/stripe-checkout/log"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../api/store/ac/constants"
import { flagAttention, verifyBinding } from "../../api/store/ac/cart-binding"

/**
 * AG6-03, last line (checkout-hardening.md section 1.3): right before Medusa
 * creates the order, inside its cart lock, the cart must still match the
 * binding stored at checkout start. Covers edits that arrive after the
 * webhook pre-check (Medusa waits 5 s before it processes a webhook). On a
 * mismatch the hook throws: no order; Medusa's compensation calls
 * refundPayment, which logs `payment.refund_required` and refunds nothing.
 */
completeCartWorkflow.hooks.validate(async ({ input }, { container }) => {
  const cartId = (input as { id?: string })?.id
  if (typeof cartId !== "string") {
    return
  }
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  // A retry after the order exists: Medusa skips creation; nothing to check.
  const { data: links } = await query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: cartId },
  })
  if (links[0]?.order_id) {
    return
  }

  const { data } = await query.graph({
    entity: "cart",
    fields: [
      "payment_collection.payment_sessions.id",
      "payment_collection.payment_sessions.provider_id",
      "payment_collection.payment_sessions.status",
    ],
    filters: { id: cartId },
  })
  const sessions: any[] = data[0]?.payment_collection?.payment_sessions ?? []
  const stripeSessions = sessions.filter(
    (ps) => ps?.provider_id === STRIPE_CHECKOUT_PROVIDER_ID
  )
  const session =
    stripeSessions.find((ps) =>
      ["authorized", "captured"].includes(ps?.status)
    ) ?? stripeSessions[0]

  const orderAccess =
    container.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const check = await verifyBinding(query, orderAccess, cartId, session?.id)
  if (check.ok) {
    return
  }
  logger.warn(
    formatLog("checkout", "payment.binding_mismatch", {
      cart_id: cartId,
      payment_session_id: session?.id,
      reason: check.reason,
      where: "completion",
    })
  )
  let eventBus: any = null
  try {
    eventBus = container.resolve(Modules.EVENT_BUS)
  } catch {
    eventBus = null
  }
  await flagAttention({
    orderAccess,
    eventBus,
    logger,
    cartId,
    paymentSessionId: session?.id,
    reason: "binding_mismatch",
  })
  throw new MedusaError(
    MedusaError.Types.NOT_ALLOWED,
    "Cart changed after checkout start"
  )
})
