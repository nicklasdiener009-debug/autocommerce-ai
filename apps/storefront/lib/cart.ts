// Cart view model. Every amount is a backend value; nothing is computed here.
import type { Money } from "./catalogue"
import type { StoreCart } from "./medusa/types"

export const MAX_LINE_QUANTITY = 10

export interface CartLineView {
  id: string
  title: string
  variantTitle: string | null
  handle: string | null
  image: string | null
  quantity: number
  unitPrice: Money | null
  lineTotal: Money | null
}

export interface CartView {
  id: string
  itemCount: number
  lines: CartLineView[]
  subtotal: Money | null
  shippingTotal: Money | null
  hasShippingMethod: boolean
  taxTotal: Money | null
  total: Money | null
}

export interface LocalisedTitles {
  products: Record<string, string>
  variants: Record<string, string>
}

function money(
  amount: number | null | undefined,
  currencyCode: string
): Money | null {
  if (
    amount === null ||
    amount === undefined ||
    !Number.isFinite(Number(amount))
  ) {
    return null
  }
  return { amount: Number(amount), currencyCode }
}

export function toCartView(
  cart: StoreCart,
  titles: LocalisedTitles = { products: {}, variants: {} },
  toImage: (url: string | null | undefined) => string | null = () => null
): CartView {
  const currency = cart.currency_code
  const lines = (cart.items ?? []).map((item) => ({
    id: item.id,
    title:
      (item.product_id && titles.products[item.product_id]) ||
      item.product_title ||
      item.title,
    variantTitle:
      (item.variant_id && titles.variants[item.variant_id]) ||
      item.variant_title ||
      null,
    handle: item.product_handle ?? null,
    image: toImage(item.thumbnail),
    quantity: item.quantity,
    unitPrice: money(item.unit_price, currency),
    lineTotal: money(item.total ?? item.subtotal, currency),
  }))
  return {
    id: cart.id,
    itemCount: lines.reduce((count, line) => count + line.quantity, 0),
    lines,
    subtotal: money(cart.item_subtotal ?? cart.subtotal, currency),
    shippingTotal: money(cart.shipping_total, currency),
    hasShippingMethod: (cart.shipping_methods ?? []).length > 0,
    taxTotal: money(cart.tax_total, currency),
    total: money(cart.total, currency),
  }
}

/** Parse a quantity from a form. Returns null when it is not 1..10. */
export function parseQuantity(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{1,2}$/.test(value)) return null
  const quantity = Number(value)
  return quantity >= 1 && quantity <= MAX_LINE_QUANTITY ? quantity : null
}
