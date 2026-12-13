import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../lib/checkout/constants"
import { formatLog } from "../../lib/log"
import { acEnvironment } from "../../lib/ops/governance-port"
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
type Logger = { warn(m: string): void; info(m: string): void }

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
 * B126-05 (IR-W2-114 M1): a session that is still `open` is expired at
 * Stripe BEFORE the edit runs. Stripe's expire is the atomic step: once it
 * succeeds no payment can complete on that session, so the edit can never
 * land under a charge (no check-then-act window). If the expire fails because
 * the shopper paid in between, the session is read again and the edit is
 * refused with 409 payment_pending. Cost: any edit after checkout start (an
 * address or e-mail change too) makes the next checkout start open a new
 * session, which an amount change already forced.
 *
 * Carts without a Stripe Checkout Session (before checkout start) cost one
 * query and no Stripe call. A Stripe error propagates: an edit is never let
 * through on a session nobody can prove unpayable.
 *
 * Registered BEFORE guestCustomerLock on POST /store/carts/:id, so a slow
 * Stripe answer never holds the guest e-mail lock (IR-W2-114 L2).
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
  const logger = req.scope.resolve(
    ContainerRegistrationKeys.LOGGER
  ) as unknown as Logger
  const stripe = createStripeClient(stripeOptionsFromEnv())
  if (!stripe) {
    // Dev and test may run without Stripe; preflight requires the key on
    // staging and production, and there an edit is never let through on a
    // session nobody can check (IR-W2-114 L1).
    const envName = acEnvironment()
    if (envName === "development" || envName === "test") {
      next()
      return
    }
    logger.warn(
      formatLog("checkout", "cart.edit_refused_stripe_unconfigured", {
        cart_id: id,
      })
    )
    res.status(503).json({
      code: "payment_unavailable",
      message: "Payments are not available right now; try again later",
    })
    return
  }
  const read = (csId: string) =>
    stripe.checkout.sessions.retrieve(csId, { expand: ["payment_intent"] })
  for (const csId of csIds) {
    let cs = await read(csId)
    if (cs.status === "open") {
      try {
        await stripe.checkout.sessions.expire(csId)
        logger.info(
          formatLog("checkout", "cart.edit_expired_open_session", {
            cart_id: id,
            checkout_session_id: csId,
          })
        )
        continue
      } catch (e) {
        // Lost a race with the shopper paying (or a Stripe error): read
        // again. Still open means the expire failed for another reason, and
        // the edit must not run on a session that can still be paid.
        cs = await read(csId)
        if (cs.status === "open") {
          throw e
        }
      }
    }
    if (paymentInFlight(cs)) {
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
