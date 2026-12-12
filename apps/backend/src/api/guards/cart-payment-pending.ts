import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import { formatLog } from "../../lib/log"
import {
  createStripeClient,
  stripeOptionsFromEnv,
} from "../../modules/stripe-checkout/client"
import {
  PAYMENT_PENDING_CODE,
  PAYMENT_PENDING_MESSAGE,
  paymentInFlight,
} from "../../modules/stripe-checkout/errors"

type Query = { graph: (c: Record<string, unknown>) => Promise<{ data: any[] }> }
type Logger = { warn(m: string): void }

/**
 * B114-08: a store cart edit (items, addresses, shipping, promotions) while
 * Stripe already shows the cart's Checkout Session paid or processing is
 * refused with `409 payment_pending`, before Medusa runs.
 *
 * Without it the edit lands, Medusa's payment refresh then fails on the
 * provider's refusal to drop a paid session and answers 500, and the paid
 * webhook later finds a cart that no longer matches what was charged (no
 * order, needs_attention). Refusing keeps the paid cart as charged, so the
 * webhook completes it normally.
 *
 * Carts without a Stripe Checkout Session (before checkout start) cost one
 * query and no Stripe call. A Stripe error propagates: an edit is never let
 * through on a session nobody can prove unpaid.
 */
export async function refuseCartEditWhilePaying(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const id = req.params.id
  // `/complete` is always 404 for store clients (AG6-02 block); Medusa does
  // not order route middlewares by definition, so step aside explicitly.
  if (!id || /\/complete\/?$/.test(req.path ?? "")) {
    next()
    return
  }
  const query = req.scope.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const { data } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "payment_collection.payment_sessions.provider_id",
      "payment_collection.payment_sessions.data",
    ],
    filters: { id },
  })
  const sessions: any[] = data[0]?.payment_collection?.payment_sessions ?? []
  const csIds = sessions
    .filter((ps) => ps?.provider_id === STRIPE_CHECKOUT_PROVIDER_ID)
    .map((ps) => ps.data?.checkout_session_id)
    .filter(
      (cs): cs is string => typeof cs === "string" && cs.startsWith("cs_")
    )
  if (!csIds.length) {
    next()
    return
  }
  const stripe = createStripeClient(stripeOptionsFromEnv())
  if (!stripe) {
    next()
    return
  }
  for (const csId of csIds) {
    const cs = await stripe.checkout.sessions.retrieve(csId, {
      expand: ["payment_intent"],
    })
    if (paymentInFlight(cs)) {
      const logger = req.scope.resolve(
        ContainerRegistrationKeys.LOGGER
      ) as unknown as Logger
      logger.warn(
        formatLog("checkout", "cart.edit_refused_payment_pending", {
          cart_id: id,
          checkout_session_id: csId,
        })
      )
      res.status(409).json({
        code: PAYMENT_PENDING_CODE,
        message: PAYMENT_PENDING_MESSAGE,
      })
      return
    }
  }
  next()
}
