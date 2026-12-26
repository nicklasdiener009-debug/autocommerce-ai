import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MathBN,
  Modules,
  QueryContext,
  getVariantAvailability,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow,
  deletePaymentSessionsWorkflow,
  refreshCartItemsWorkflow,
  refreshPaymentCollectionForCartWorkflow,
} from "@medusajs/medusa/core-flows"
import { ORDER_ACCESS_MODULE } from "../../../../../../modules/order-access"
import type OrderAccessModuleService from "../../../../../../modules/order-access/service"
import { toCents } from "../../../../../../modules/stripe-checkout/money"
import { formatLog } from "../../../../../../lib/log"
import {
  isPaymentPendingError,
  PAYMENT_PENDING_CODE,
  PAYMENT_PENDING_MESSAGE,
  paymentInFlight,
  paymentPendingError,
} from "../../../../../../modules/stripe-checkout/errors"
import {
  createStripeClient,
  stripeOptionsFromEnv,
} from "../../../../../../modules/stripe-checkout/client"
import type Stripe from "stripe"
import {
  BINDING_CART_FIELDS,
  bindingHash,
  compareBinding,
  loadBindingCart,
} from "../../../../../../lib/checkout/cart-binding"
import {
  checkLinePrices,
  PRICE_CHANGED_CODE,
  PRICE_CHANGED_MESSAGE,
  PriceChangedError,
  PRICING_CART_FIELDS,
} from "../../../../../../lib/checkout/current-price"
import {
  BELOW_STORE_PRICE_CODE,
  BELOW_STORE_PRICE_MESSAGE,
  PRICE_FLOOR_CART_FIELDS,
  evaluatePriceFloor,
  loadPriceFloorInput,
} from "../../../../../../lib/store-pricing/price-floor"
import {
  PROMOTION_LIMIT_CART_FIELDS,
  PROMOTION_LIMIT_CODE,
  PROMOTION_LIMIT_MESSAGE,
  cartUsageActions,
  cartUsageContext,
  overrunEvidence,
} from "../../../../../../lib/checkout/promotion-limit"
import { overrunNeeds } from "../../../../../../lib/checkout/promotion-overrun"
import {
  promotionCodes,
  promotionHoldKey,
  promotionsInFlight,
} from "../../../../../../lib/checkout/promotion-hold"
import { reuseCandidate, reuseRefusal } from "../../../session-reuse"
import {
  CART_ID_PATTERN,
  MARKET_LOCALE,
  STRIPE_CHECKOUT_PROVIDER_ID,
  cartLockKey,
} from "../../../../../../lib/checkout/constants"
import {
  CheckoutError,
  MAX_LINE_QUANTITY,
  addressProblem,
  emailSchema,
  sameAddress,
} from "../../../validation"
import {
  startCartLimiter,
  buyerEmailKey,
  startEmailLimiter,
  startIpLimiter,
} from "../../../rate-limits"
import { heldVariantIds } from "../../../../../../lib/store-pricing/margin-hold"
import {
  assertCartInStoreMarket,
  assertStoreActive,
} from "../../../../../../lib/checkout/store-active"
import { resolveReturnBase, StoreReturnUrlError } from "../../return-url"
import {
  checkLimit,
  clientIpKey,
  sendRateLimited,
} from "../../../../../../lib/rate-limit"

/**
 * POST /store/ac/checkout/:cart_id/start (first-shopping-journey.md section 5).
 * The one checkout entry point: validates the cart, creates or reuses the
 * Stripe Checkout payment session, and issues the guest order access token.
 */

type Query = {
  graph: (
    config: Record<string, unknown>,
    options?: Record<string, unknown>
  ) => Promise<{ data: any[] }>
}

async function loadCart(query: Query, cartId: string) {
  const { data } = await query.graph({
    entity: "cart",
    fields: [
      ...new Set([
        "id",
        "email",
        "completed_at",
        "currency_code",
        "sales_channel_id",
        "region_id",
        "region.currency_code",
        "region.countries.iso_2",
        "total",
        "shipping_address.*",
        "billing_address.*",
        "items.id",
        "items.quantity",
        "items.variant_id",
        "items.unit_price",
        "items.is_custom_price",
        "shipping_methods.id",
        "shipping_methods.shipping_option_id",
        "payment_collection.id",
        "payment_collection.amount",
        "payment_collection.payment_sessions.id",
        "payment_collection.payment_sessions.provider_id",
        "payment_collection.payment_sessions.status",
        "payment_collection.payment_sessions.amount",
        "payment_collection.payment_sessions.data",
        // AG6-03 / S3-05: the binding is computed from this same read.
        ...BINDING_CART_FIELDS,
        ...PRICING_CART_FIELDS,
        ...PRICE_FLOOR_CART_FIELDS,
        ...PROMOTION_LIMIT_CART_FIELDS,
      ]),
    ],
    filters: { id: cartId },
  })
  return data[0]
}

/** Every business rule of section 5, in the order the codes are documented. */
async function validateCart(
  query: Query,
  cart: any,
  salesChannelIds: string[],
  logger: { warn(m: string): void }
) {
  if (
    !cart ||
    (salesChannelIds.length && !salesChannelIds.includes(cart.sales_channel_id))
  ) {
    throw new CheckoutError("invalid_cart", "Cart not found")
  }
  if (cart.completed_at) {
    throw new CheckoutError("cart_completed", "Cart is already completed")
  }
  const countries: string[] = (cart.region?.countries ?? []).map(
    (c: any) => c.iso_2
  )
  const regionCountry = countries.length === 1 ? countries[0] : undefined
  if (
    !regionCountry ||
    !MARKET_LOCALE[regionCountry] ||
    cart.currency_code !== "eur" ||
    cart.region?.currency_code !== "eur"
  ) {
    throw new CheckoutError("unsupported_country", "Market not supported")
  }
  if (!cart.items?.length) {
    throw new CheckoutError("invalid_cart", "Cart is empty")
  }
  if (!cart.email) {
    throw new CheckoutError("missing_field", "Email is missing")
  }
  if (!emailSchema.safeParse(cart.email).success) {
    throw new CheckoutError("invalid_email", "Email is not valid")
  }
  const shipping = addressProblem(cart.shipping_address, regionCountry)
  if (shipping) {
    throw new CheckoutError(shipping.code, shipping.message)
  }
  const billing = addressProblem(cart.billing_address, regionCountry)
  if (billing) {
    throw new CheckoutError(billing.code, `Billing: ${billing.message}`)
  }
  if (!sameAddress(cart.shipping_address, cart.billing_address)) {
    throw new CheckoutError(
      "invalid_address",
      "Billing address must equal shipping address"
    )
  }

  // Items: variant exists, product published and in the sales channel, priced
  // for the region in EUR, inventory managed and in stock.
  const variantIds: string[] = cart.items
    .map((i: any) => i.variant_id)
    .filter(Boolean)
  if (variantIds.length !== cart.items.length) {
    throw new CheckoutError(
      "item_unavailable",
      "An item is no longer available"
    )
  }
  for (const item of cart.items) {
    const q = Number(item.quantity)
    if (!Number.isInteger(q) || q < 1 || q > MAX_LINE_QUANTITY) {
      throw new CheckoutError(
        "item_unavailable",
        "Item quantity is not allowed"
      )
    }
    if (item.unit_price === null || item.unit_price === undefined) {
      throw new CheckoutError("item_unavailable", "An item has no price")
    }
    // Our shop never sets one, and a refresh keeps it, so the line could never
    // pass the current-price check.
    if (item.is_custom_price) {
      logger.warn(
        formatLog("checkout", "start.custom_price_refused", {
          cart_id: cart.id,
        })
      )
      throw new CheckoutError(
        "item_unavailable",
        "An item is no longer available"
      )
    }
  }
  const uniqueIds = [...new Set(variantIds)]
  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "sku",
      "manage_inventory",
      "product.status",
      "product.sales_channels.id",
      "calculated_price.calculated_amount",
      "calculated_price.currency_code",
    ],
    filters: { id: uniqueIds },
    context: {
      calculated_price: QueryContext({
        region_id: cart.region_id,
        currency_code: "eur",
      }),
    },
  })
  const byId = new Map(variants.map((v: any) => [v.id, v]))
  const availability = await getVariantAvailability(query as never, {
    variant_ids: uniqueIds,
    sales_channel_id: cart.sales_channel_id,
  })
  const needed = new Map<string, number>()
  for (const item of cart.items) {
    needed.set(
      item.variant_id,
      (needed.get(item.variant_id) ?? 0) + Number(item.quantity)
    )
  }
  for (const [variantId, qty] of needed) {
    const v: any = byId.get(variantId)
    const inChannel = v?.product?.sales_channels?.some(
      (sc: any) => sc?.id === cart.sales_channel_id
    )
    const priced =
      v?.calculated_price?.calculated_amount !== null &&
      v?.calculated_price?.calculated_amount !== undefined &&
      v?.calculated_price?.currency_code === "eur"
    const available = availability[variantId]?.availability ?? 0
    if (
      !v ||
      !v.sku ||
      v.product?.status !== "published" ||
      !inChannel ||
      !priced ||
      v.manage_inventory !== true ||
      available < qty
    ) {
      throw new CheckoutError(
        "item_unavailable",
        "An item is no longer available"
      )
    }
  }

  if (
    !cart.shipping_methods?.length ||
    !cart.shipping_methods[0]?.shipping_option_id
  ) {
    throw new CheckoutError("no_shipping_method", "Choose a shipping method")
  }
  // The chosen option must serve the cart's country (its service zone), or a
  // changed address could keep a method that was valid for another country.
  const { data: options } = await query.graph({
    entity: "shipping_option",
    fields: ["id", "service_zone.geo_zones.country_code"],
    filters: { id: cart.shipping_methods[0].shipping_option_id },
  })
  const zoneCountries: string[] = (
    options[0]?.service_zone?.geo_zones ?? []
  ).map((g: any) => String(g?.country_code ?? "").toLowerCase())
  if (!zoneCountries.includes(regionCountry)) {
    throw new CheckoutError(
      "no_shipping_method",
      "The shipping method is not available for this country"
    )
  }

  const linePrices = await checkLinePrices(query, cart)
  if (linePrices === "unpriced") {
    throw new CheckoutError("item_unavailable", "An item has no price")
  }
  return { regionCountry, priceChanged: linePrices === "changed" }
}

/**
 * Refuses (409 payment_pending) before any workflow runs when Stripe shows an
 * existing Checkout Session of this cart paid or processing. Medusa's
 * delete-payment-sessions step swallows the provider's refusal and fails with
 * a generic error, so the start route checks itself (code review AG6-06).
 * If Stripe cannot be reached this throws, and start fails rather than
 * replacing a session nobody can prove unpaid.
 *
 * Returns the retrieved Checkout Sessions by id, so the reuse check (AG6-04)
 * needs no second Stripe call.
 */
async function assertNoPaymentInFlight(
  cart: any
): Promise<Map<string, Stripe.Checkout.Session>> {
  const retrieved = new Map<string, Stripe.Checkout.Session>()
  const sessions: any[] = cart.payment_collection?.payment_sessions ?? []
  const ids = sessions
    .filter((ps) => ps.provider_id === STRIPE_CHECKOUT_PROVIDER_ID)
    .map((ps) => ps.data?.checkout_session_id)
    .filter(
      (id): id is string => typeof id === "string" && id.startsWith("cs_")
    )
  if (!ids.length) {
    return retrieved
  }
  const stripe = createStripeClient(stripeOptionsFromEnv())
  if (!stripe) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Stripe Checkout is not configured"
    )
  }
  for (const id of ids) {
    const cs = await stripe.checkout.sessions.retrieve(id, {
      expand: ["payment_intent"],
    })
    if (paymentInFlight(cs)) {
      throw paymentPendingError()
    }
    retrieved.set(id, cs)
  }
  return retrieved
}

/**
 * Brings a cart with an outdated line price up to date, so the customer can
 * review it and start again. The payment sessions go first (this expires their
 * Checkout Sessions, or fails if one was just paid): a refresh alone keeps
 * them when the cart total happens to stay the same.
 */
async function repriceCart(scope: MedusaRequest["scope"], cart: any) {
  const ids: string[] = (cart.payment_collection?.payment_sessions ?? []).map(
    (ps: any) => ps.id
  )
  if (ids.length) {
    try {
      await deletePaymentSessionsWorkflow(scope).run({ input: { ids } })
    } catch (e) {
      // Medusa hides why a session was kept. If the customer just paid, say so.
      await assertNoPaymentInFlight(cart).catch((again) => {
        if (isPaymentPendingError(again)) {
          throw again
        }
      })
      throw e
    }
  }
  await refreshCartItemsWorkflow(scope).run({
    input: { cart_id: cart.id, force_refresh: true },
  })
}

/** Thrown inside the cart lock when the buyer's e-mail is over its start limit. */
class BuyerVelocityError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("buyer velocity")
    this.name = "BuyerVelocityError"
  }
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  const query = req.scope.resolve(
    ContainerRegistrationKeys.QUERY
  ) as unknown as Query
  const locking = req.scope.resolve(Modules.LOCKING)
  const orderAccess =
    req.scope.resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
  const cartId = String(req.params.cart_id ?? "")
  const salesChannelIds: string[] =
    (req as any).publishable_key_context?.sales_channel_ids ?? []

  try {
    if (!CART_ID_PATTERN.test(cartId)) {
      throw new CheckoutError("invalid_cart", "Cart not found")
    }
    // B-04 / R-024: shared per-IP ceiling and per-cart throttle (each call
    // may create a Stripe Checkout Session). Both fail open if Redis is down.
    for (const [limiter, id] of [
      [startIpLimiter, clientIpKey(req)],
      [startCartLimiter, cartId],
    ] as const) {
      const d = await checkLimit(limiter, id, logger)
      if (!d.allowed) {
        sendRateLimited(res, d.retryAfterSeconds)
        return
      }
    }
    const result = await locking.execute(
      cartLockKey(cartId),
      async () => {
        const first = await loadCart(query, cartId)
        // B158-05: a limited promotion is counted and its new session bound
        // under one lock per code, so two starts never both take its last
        // use (lock order: cart, then codes sorted; never the reverse).
        const holdCodes = promotionCodes(cartUsageActions(first))
        const job = async () => {
          let cart = first
          // A cart opened before its store was paused or archived must not
          // start checkout (AG-014-02).
          if (cart && !cart.completed_at) {
            await assertStoreActive(req.scope, cart.sales_channel_id)
            // FINAL-03: a held variant (open margin-floor or missing-cost
            // alert) is not for sale; checkout does not start.
            const held = await heldVariantIds(
              req.scope,
              cart.sales_channel_id,
              (cart.items ?? [])
                .map((i: any) => i.variant_id)
                .filter((v: unknown): v is string => typeof v === "string")
            )
            if (held.size) {
              logger.warn(
                formatLog("checkout", "start.margin_hold", { cart_id: cartId })
              )
              throw new CheckoutError(
                "item_unavailable",
                "An item is no longer available"
              )
            }
          }
          const { regionCountry, priceChanged } = await validateCart(
            query,
            cart,
            salesChannelIds,
            logger
          )
          await assertCartInStoreMarket(
            req.scope,
            cart.sales_channel_id,
            regionCountry
          )
          // B135-03: velocity per buyer e-mail (hashed; the address is never
          // a limiter key or logged).
          {
            const d = await checkLimit(
              startEmailLimiter,
              buyerEmailKey(cart.email),
              logger
            )
            if (!d.allowed) throw new BuyerVelocityError(d.retryAfterSeconds)
          }
          const locale = MARKET_LOCALE[regionCountry]
          // AG-007-05: the return URL comes from the cart's store profile,
          // chosen here on the server (never from the request).
          const returnBase = await resolveReturnBase(req.scope, cart, logger)
          // AG6-03 / S3-05: bind exactly the snapshot that validateCart checked.
          // Medusa's store cart workflows lock the cart id, not this route's
          // lock key, so an edit may land while start runs; every later read
          // must still match this hash or start fails (nothing unvalidated is
          // ever bound or handed out).
          const validatedHash = bindingHash(cart)
          const assertUnchanged = async (current?: any) => {
            const now = current ?? (await loadBindingCart(query, cartId))
            if (bindingHash(now) !== validatedHash) {
              logger.info(
                formatLog("checkout", "start.cart_changed", { cart_id: cartId })
              )
              throw new CheckoutError(
                "invalid_cart",
                "The cart changed during checkout start; please try again"
              )
            }
          }
          const retrieved = await assertNoPaymentInFlight(cart)
          if (priceChanged) {
            await repriceCart(req.scope, cart)
            logger.info(
              formatLog("checkout", "start.price_changed", { cart_id: cartId })
            )
            // A price rule on the cart total can undo itself with every reprice
            // (market-and-checkout-rules.md section 4). Only logged, so a failing
            // read never replaces the answer.
            const again = await loadCart(query, cartId)
              .then((repriced) => checkLinePrices(query, repriced))
              .catch(() => null)
            if (again === "changed") {
              logger.warn(
                formatLog("checkout", "start.price_unstable", {
                  cart_id: cartId,
                })
              )
            }
            throw new PriceChangedError()
          }
          // AG-007-20: no promotion or non-store channel sells a store product
          // below its approved store price (owner rule P7).
          const floor = evaluatePriceFloor(
            await loadPriceFloorInput(req.scope, cart)
          )
          if (floor) {
            logger.warn(
              formatLog("checkout", "start.below_store_price", {
                cart_id: cartId,
                reason: floor.reason,
              })
            )
            throw new CheckoutError(
              BELOW_STORE_PRICE_CODE,
              BELOW_STORE_PRICE_MESSAGE,
              409
            )
          }

          // B126-02 (decision F1): a promotion whose usage limit or campaign
          // budget has no room left is refused before payment. Medusa counts a
          // use only when the paid order is created, so this keeps an overrun
          // after payment rare (two carts racing for the last use); that case
          // is honoured and alerted (lib/checkout/promotion-overrun.ts).
          const actions = cartUsageActions(cart)
          if (actions.length) {
            // B158-05: `cart` is still the snapshot the code locks were taken
            // from (`first`), so its codes are exactly `holdCodes`. A code
            // added by a concurrent edit changes the cart total, which the
            // binding hash check below refuses before any session is bound.
            const codes = holdCodes
            const [full] = await overrunNeeds(
              req.scope.resolve(Modules.PROMOTION) as never,
              actions,
              cartUsageContext(cart),
              await promotionsInFlight(
                req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION),
                codes,
                cartId,
                Math.floor(Date.now() / 1000)
              )
            )
            if (full) {
              logger.info(
                formatLog("checkout", "start.promotion_limit_reached", {
                  cart_id: cartId,
                  ...overrunEvidence(full),
                })
              )
              throw new CheckoutError(
                PROMOTION_LIMIT_CODE,
                PROMOTION_LIMIT_MESSAGE,
                409
              )
            }
          }

          // Payment collection: create it, or bring its amount in line with the
          // cart (refresh deletes stale sessions, which expires their Checkout
          // Sessions).
          if (!cart.payment_collection) {
            await createPaymentCollectionForCartWorkflow(req.scope).run({
              input: { cart_id: cartId },
            })
            cart = await loadCart(query, cartId)
          } else if (!MathBN.eq(cart.payment_collection.amount, cart.total)) {
            await refreshPaymentCollectionForCartWorkflow(req.scope).run({
              input: { cart_id: cartId },
            })
            cart = await loadCart(query, cartId)
          }
          const totalCents = toCents(cart.total)
          if (totalCents <= 0) {
            throw new CheckoutError("invalid_cart", "Nothing to pay")
          }

          await assertUnchanged(cart)
          const currentHash = validatedHash

          // B-03: the token is rotated only after reuse or creation succeeded.
          const access = await orderAccess.ensureOrderRef(cartId)
          const candidate = reuseCandidate(cart, totalCents, access.order_ref)
          let existing: any = null
          if (candidate) {
            // AG6-04: Stripe must still show it open and bound to this cart,
            // and the cart must still be what start validated (AG6-03).
            // A session made for another return URL (store URL changed) is
            // never handed out again.
            const sameReturn =
              (candidate.data.return_base ?? null) ===
              ("return_base" in returnBase ? returnBase.return_base : null)
            const refusal =
              (sameReturn ? null : "return_url_changed") ??
              reuseRefusal(
                candidate,
                retrieved.get(candidate.data.checkout_session_id),
                {
                  totalCents,
                  orderRef: access.order_ref,
                  nowSeconds: Math.floor(Date.now() / 1000),
                }
              ) ??
              (compareBinding(
                await orderAccess.findByCart(cartId),
                candidate.id,
                currentHash
              ).ok
                ? null
                : "binding_changed")
            if (refusal) {
              logger.info(
                formatLog("checkout", "start.not_reused", {
                  order_ref: access.order_ref,
                  payment_session_id: candidate.id,
                  reason: refusal,
                })
              )
            } else {
              existing = candidate
            }
          }
          if (existing) {
            logger.info(
              formatLog("checkout", "start.reused", {
                order_ref: access.order_ref,
                payment_session_id: existing.id,
              })
            )
            await assertUnchanged()
            return {
              checkout_url: existing.data.checkout_url as string,
              order_ref: access.order_ref,
              access_token: await orderAccess.rotateToken(cartId),
            }
          }

          // Creates a new Medusa payment session. Medusa first deletes the old
          // ones, which expires their Checkout Sessions (or refuses if one was
          // already paid: see the provider's expireOrRefuse).
          const { result: session } = await createPaymentSessionsWorkflow(
            req.scope
          ).run({
            input: {
              payment_collection_id: cart.payment_collection.id,
              provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
              data: {
                cart_id: cartId,
                order_ref: access.order_ref,
                email: cart.email,
                locale,
                ...returnBase,
              },
            },
          })
          const url = (session as any)?.data?.checkout_url
          if (typeof url !== "string") {
            throw new MedusaError(
              MedusaError.Types.INVALID_DATA,
              "payment session has no checkout URL"
            )
          }
          // Bound before the URL leaves the backend, so no webhook can come
          // first. If this fails, start fails, and the unbound session can
          // never complete an order (fail closed).
          await orderAccess.setBinding(cartId, (session as any).id, currentHash)
          await assertUnchanged()
          logger.info(
            formatLog("checkout", "start.created", {
              order_ref: access.order_ref,
              payment_session_id: (session as any).id,
            })
          )
          return {
            checkout_url: url,
            order_ref: access.order_ref,
            access_token: await orderAccess.rotateToken(cartId),
          }
        }
        return holdCodes.length
          ? await locking.execute(holdCodes.map(promotionHoldKey), job, {
              timeout: 15,
            })
          : await job()
      },
      { timeout: 15 }
    )
    res.status(200).json({
      checkout_url: result.checkout_url,
      order_ref: result.order_ref,
      access_token: result.access_token,
    })
  } catch (e) {
    if (e instanceof BuyerVelocityError) {
      logger.warn(formatLog("checkout", "start.buyer_velocity", {}))
      sendRateLimited(res, e.retryAfterSeconds)
      return
    }
    if (e instanceof CheckoutError) {
      res.status(e.status).json({ code: e.code, message: e.message })
      return
    }
    if (e instanceof StoreReturnUrlError) {
      res.status(e.status).json({ code: e.code, message: e.message })
      return
    }
    if (e instanceof PriceChangedError) {
      res.status(409).json({
        code: PRICE_CHANGED_CODE,
        message: PRICE_CHANGED_MESSAGE,
      })
      return
    }
    if (isPaymentPendingError(e)) {
      res.status(409).json({
        code: PAYMENT_PENDING_CODE,
        message: PAYMENT_PENDING_MESSAGE,
      })
      return
    }
    logger.error(
      formatLog("checkout", "start.failed", { reason: (e as Error)?.name })
    )
    res
      .status(500)
      .json({ code: "unexpected", message: "Checkout could not be started" })
  }
}
