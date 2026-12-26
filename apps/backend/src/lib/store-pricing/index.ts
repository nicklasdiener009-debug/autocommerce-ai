import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { formatLog } from "../log"
import { gpsrRequired, gpsrStatus } from "../product-safety"
import { heldVariantIds } from "./margin-hold"

/**
 * Store prices on product pages and carts (product-lifecycle.md section 7.2,
 * D-032). Each store is one sales channel; its prices sit in an `override`
 * price list with the single rule `sales_channel_id = [the store's channel]`.
 *
 * Medusa 2.23.0 puts the cart's sales channel into the price context when a
 * line is added or changed, but not on the product routes and not when a cart
 * is created with items (multi-store-pricing-spike.md section 1). The pieces
 * below close those two gaps and keep a cart in the store it was created in.
 * Wiring: `src/api/middlewares.ts` and `src/workflows/hooks/create-cart-pricing.ts`.
 */

export const LOG_SCOPE = "store-pricing"
export const AMBIGUOUS_KEY_EVENT = "store_price.ambiguous_key"
export const SALES_CHANNEL_NOT_ALLOWED = {
  code: "sales_channel_not_allowed",
  message: "The sales channel of a cart cannot be changed",
} as const

/** The store routes whose responses carry `calculated_price`. */
export const STORE_PRICED_ROUTES = [
  "/store/products",
  "/store/products/:id",
  "/store/product-variants",
  "/store/product-variants/:id",
] as const

type StoreRequest = MedusaRequest & {
  publishable_key_context?: { sales_channel_ids?: string[] }
}

/**
 * The one sales channel of the request's publishable key, or `undefined` when
 * the key has none or several. Several channels never name a store, so no
 * channel is guessed.
 */
export function storeChannel(salesChannelIds: readonly string[] | undefined): {
  channel?: string
  count: number
} {
  const channels = new Set(salesChannelIds ?? [])
  return channels.size === 1
    ? { channel: [...channels][0], count: 1 }
    : { count: channels.size }
}

/**
 * Product-route middleware. Adds the publishable key's single channel to
 * `req.pricingContext`, so the page shows the price the cart charges. It runs
 * after Medusa's own `setPricingContext` (same matcher, core routes load
 * first), which leaves `pricingContext` unset when no price was requested; then
 * nothing is added. A key with several channels gets no channel (the base
 * price, as without this middleware) and one log line without IDs.
 */
export function addStoreToPricingContext(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  const { pricingContext, publishable_key_context } = req as StoreRequest
  if (pricingContext) {
    const { channel, count } = storeChannel(
      publishable_key_context?.sales_channel_ids
    )
    if (channel) {
      ;(pricingContext as Record<string, unknown>).sales_channel_id = channel
    } else if (count > 1) {
      req.scope
        .resolve(ContainerRegistrationKeys.LOGGER)
        .warn(
          formatLog(LOG_SCOPE, AMBIGUOUS_KEY_EVENT, { sales_channels: count })
        )
    }
  }
  next()
}

/**
 * Guard for `POST /store/carts/:id`. Medusa accepts a new `sales_channel_id`
 * there without checking the publishable key and without repricing the lines,
 * so any value, `null` included, is refused (400 `sales_channel_not_allowed`).
 */
export function rejectSalesChannelChange(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const body = req.body
  if (
    body !== null &&
    typeof body === "object" &&
    Object.prototype.hasOwnProperty.call(body, "sales_channel_id")
  ) {
    res.status(400).json(SALES_CHANNEL_NOT_ALLOWED)
    return
  }
  next()
}

/**
 * Guard for `POST /store/carts`. Medusa checks a body `sales_channel_id`
 * against the publishable key only when the key has channels, so a key without
 * one could create a cart in any store. A body channel is accepted only when it
 * is the key's single channel (400 `sales_channel_not_allowed` otherwise).
 */
export function requireKeyChannelOnCartCreate(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const body = req.body
  if (
    body !== null &&
    typeof body === "object" &&
    Object.prototype.hasOwnProperty.call(body, "sales_channel_id")
  ) {
    const { channel } = storeChannel(
      (req as StoreRequest).publishable_key_context?.sales_channel_ids
    )
    const requested = (body as Record<string, unknown>).sales_channel_id
    if (!channel || requested !== channel) {
      res.status(400).json(SALES_CHANNEL_NOT_ALLOWED)
      return
    }
  }
  next()
}

export const PRICE_LISTS_MANAGED = {
  code: "price_lists_managed",
  message: "Price lists are managed by the store service",
} as const

/**
 * Guard for the Medusa admin price-list write routes. A list without its
 * `sales_channel_id` rule would apply to every store, and a `sale` list would
 * show a discount (D-032), so store prices are written only through the
 * `store_launch` service (product-lifecycle.md section 7.2): 403 here.
 */
export function rejectAdminPriceListWrites(
  _req: MedusaRequest,
  res: MedusaResponse,
  _next: MedusaNextFunction
) {
  res.status(403).json(PRICE_LISTS_MANAGED)
}

/**
 * Result of the `createCartWorkflow` `setPricingContext` hook: the cart's own
 * sales channel, which Medusa resolved from the body or the publishable key
 * and already validated. Nothing is added when there is none.
 */
export function cartPricingContext(input: {
  salesChannel?: { id?: string | null } | null
}): { sales_channel_id?: string } {
  const id = input.salesChannel?.id
  return id ? { sales_channel_id: id } : {}
}

export const PRODUCT_SAFETY_MISSING = {
  code: "product_safety_missing",
  message: "This product has no complete safety information and cannot be sold",
} as const

export const PRODUCT_NOT_AVAILABLE = {
  code: "product_not_available",
  message: "This product is not for sale in this store",
} as const

/**
 * Guard for `POST /store/carts/:id/line-items` and, with `items`, for
 * `POST /store/carts`. Medusa does not check that a variant's product is
 * published in the cart's sales channel, so an unpublished product could still
 * be added at the store's kept price. The product must be published and
 * linked to the cart's channel (the key's single channel on cart creation);
 * otherwise 409 `product_not_available`, also when no channel resolves. A lookup error reaches Medusa's error
 * handler and nothing is added (fails closed).
 */
export async function requireVariantInCartChannel(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const body = (req.body ?? {}) as Record<string, unknown>
  const variantIds: string[] = []
  if (req.params?.id) {
    if (typeof body.variant_id === "string") variantIds.push(body.variant_id)
  } else if (Array.isArray(body.items)) {
    for (const item of body.items as Record<string, unknown>[]) {
      if (typeof item?.variant_id === "string") variantIds.push(item.variant_id)
    }
  }
  if (!variantIds.length) {
    next()
    return
  }
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  let channel: string | undefined
  if (req.params?.id) {
    const { data } = await query.graph({
      entity: "cart",
      fields: ["sales_channel_id"],
      filters: { id: req.params.id },
    })
    channel = (data[0] as { sales_channel_id?: string | null } | undefined)
      ?.sales_channel_id as string | undefined
    if (!channel) {
      // Fail closed: without a channel nothing proves the product is for sale.
      res.status(409).json(PRODUCT_NOT_AVAILABLE)
      return
    }
  } else {
    channel =
      typeof body.sales_channel_id === "string"
        ? body.sales_channel_id
        : storeChannel(
            (req as StoreRequest).publishable_key_context?.sales_channel_ids
          ).channel
    if (!channel) {
      res.status(409).json(PRODUCT_NOT_AVAILABLE)
      return
    }
  }
  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "product.status",
      "product.sales_channels.id",
      "product.metadata",
    ],
    filters: { id: variantIds },
  })
  const found = new Map(
    (variants as any[]).map((v) => [
      v.id as string,
      v.product?.status === "published" &&
        (v.product.sales_channels ?? []).some((c: any) => c.id === channel),
    ])
  )
  // Unknown variants are left to Medusa's own 404.
  if (variantIds.some((id) => found.has(id) && !found.get(id))) {
    res.status(409).json(PRODUCT_NOT_AVAILABLE)
    return
  }
  // B170-04 (IR-W2-199 M2): supplier products are published by hand in admin,
  // so the catalogue import gate never saw them. Without complete GPSR data
  // (`metadata.ac_safety`, Art. 19 Reg. (EU) 2023/988) nothing is added.
  if (
    gpsrRequired() &&
    (variants as any[]).some(
      (v) => !gpsrStatus(v.product?.metadata?.ac_safety).ok
    )
  ) {
    res.status(409).json(PRODUCT_SAFETY_MISSING)
    return
  }
  // FINAL-03: a margin-floor or missing-cost hold makes it not for sale.
  const held = await heldVariantIds(req.scope, channel, variantIds)
  if (variantIds.some((id) => held.has(id))) {
    res.status(409).json(PRODUCT_NOT_AVAILABLE)
    return
  }
  next()
}

/**
 * Guard for `POST /store/carts/:id/line-items/:line_id` (quantity update).
 * Raising the quantity of a line whose product was unpublished or removed from
 * the cart's channel since it was added would keep selling it at the old price,
 * so a raise is refused with 409 `product_not_available`. Lowering or keeping
 * the quantity stays allowed. Fails closed: no resolvable cart channel, line
 * or variant, or a lookup error, refuses the raise.
 */
export async function requireLineProductAvailableOnRaise(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const body = (req.body ?? {}) as Record<string, unknown>
  const quantity = body.quantity
  if (typeof quantity !== "number") {
    next()
    return
  }
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "cart",
    fields: [
      "sales_channel_id",
      "items.id",
      "items.quantity",
      "items.variant_id",
    ],
    filters: { id: req.params.id },
  })
  const cart = data[0] as
    | {
        sales_channel_id?: string | null
        items?: { id: string; quantity: number; variant_id?: string | null }[]
      }
    | undefined
  const line = cart?.items?.find((i) => i.id === req.params.line_id)
  if (!cart || !line) {
    // Unknown cart or line: Medusa answers 404 itself.
    next()
    return
  }
  if (quantity <= line.quantity) {
    next()
    return
  }
  const channel = cart.sales_channel_id
  if (!channel || !line.variant_id) {
    res.status(409).json(PRODUCT_NOT_AVAILABLE)
    return
  }
  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: ["id", "product.status", "product.sales_channels.id"],
    filters: { id: [line.variant_id] },
  })
  const v = (variants as any[])[0]
  const ok =
    v?.product?.status === "published" &&
    (v.product.sales_channels ?? []).some((c: any) => c.id === channel) &&
    // FINAL-03: no raise while a margin-floor or missing-cost hold is open.
    !(await heldVariantIds(req.scope, channel, [line.variant_id])).has(
      line.variant_id
    )
  if (!ok) {
    res.status(409).json(PRODUCT_NOT_AVAILABLE)
    return
  }
  next()
}
