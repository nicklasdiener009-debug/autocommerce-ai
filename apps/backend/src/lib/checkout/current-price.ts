import { QueryContext } from "@medusajs/framework/utils"
import { toCents } from "../../modules/stripe-checkout/money"

/**
 * Current-price check for checkout start. A cart line keeps the price it got
 * when it was last priced, so start recalculates each line and refuses to sell
 * at a price that is no longer valid.
 */

export const PRICE_CHANGED_CODE = "price_changed"
export const PRICE_CHANGED_MESSAGE =
  "A price in the cart changed; review the cart and try again"

/** The cart was repriced instead of being sent to Stripe (409). */
export class PriceChangedError extends Error {
  constructor() {
    super(PRICE_CHANGED_MESSAGE)
    this.name = "PriceChangedError"
  }
}

/**
 * Cart fields the check needs. The pricing ones are those of Medusa's forced
 * refresh (core-flows 2.23.0 `cartFieldsForRefreshSteps`, not exported): if the
 * two disagree, a cart is refused and repriced forever. Keep in step on a
 * Medusa upgrade.
 */
export const PRICING_CART_FIELDS = [
  "id",
  "sales_channel_id",
  "currency_code",
  "region_id",
  "shipping_address.city",
  "shipping_address.country_code",
  "shipping_address.province",
  "shipping_address.postal_code",
  "item_total",
  "total",
  "locale",
  "email",
  "region.*",
  "customer.*",
  "customer.groups.*",
  "items.is_tax_inclusive",
]

/** The context of core-flows `getVariantsAndItemsWithPrices` for one quantity. */
function pricingContext(cart: any, quantity: number) {
  const address = cart.shipping_address
  // The start route also loads the countries; a forced refresh does not.
  const region = { ...cart.region }
  delete region.countries
  return {
    id: cart.id,
    sales_channel_id: cart.sales_channel_id,
    currency_code: cart.currency_code,
    region_id: cart.region_id,
    shipping_address: {
      city: address?.city,
      country_code: address?.country_code,
      province: address?.province,
      postal_code: address?.postal_code,
    },
    item_total: cart.item_total,
    total: cart.total,
    locale: cart.locale,
    email: cart.email,
    customer_id: cart.customer_id,
    customer: cart.customer,
    // With more than 10 values Medusa drops rule names it has not cached. The
    // region keeps this context above 10, like the one of a forced refresh.
    region,
    quantity,
  }
}

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>
}

/**
 * Compares every line's unit price (in cents) and VAT basis with the price
 * Medusa calculates now. `unpriced`: a line has no EUR price in the cart's own context.
 */
export async function checkLinePrices(
  query: Query,
  cart: any
): Promise<"current" | "changed" | "unpriced"> {
  // Quantity tiers: the price depends on the line's own quantity.
  const byQuantity = new Map<number, any[]>()
  for (const item of cart.items) {
    const quantity = Number(item.quantity)
    byQuantity.set(quantity, [...(byQuantity.get(quantity) ?? []), item])
  }
  let changed = false
  for (const [quantity, items] of byQuantity) {
    const { data } = await query.graph({
      entity: "product_variant",
      fields: [
        "id",
        "calculated_price.calculated_amount",
        "calculated_price.currency_code",
        "calculated_price.is_calculated_price_tax_inclusive",
      ],
      filters: { id: [...new Set(items.map((i) => i.variant_id))] },
      context: {
        calculated_price: QueryContext(pricingContext(cart, quantity)),
      },
    })
    const prices = new Map(data.map((v) => [v.id, v.calculated_price]))
    for (const item of items) {
      const price = prices.get(item.variant_id)
      const amount = price?.calculated_amount
      if (
        amount === null ||
        amount === undefined ||
        price.currency_code !== "eur"
      ) {
        return "unpriced"
      }
      if (
        toCents(item.unit_price) !== toCents(amount) ||
        !!item.is_tax_inclusive !== !!price.is_calculated_price_tax_inclusive
      ) {
        changed = true
      }
    }
  }
  return changed ? "changed" : "current"
}
