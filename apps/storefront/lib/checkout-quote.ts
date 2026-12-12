import type { CartView } from "./cart"
import { readMoney } from "./money"
import type { StoreShippingOption } from "./medusa/types"
import { pickShippingOption } from "./shipping"

/**
 * What the final checkout step shows next to the order button (EU: the total
 * price incl. delivery costs must be visible before the binding order).
 * Display only: the server action still compares the shown total with the
 * backend's total after the shipping method is stored (`price_changed`).
 */
export type CheckoutQuote =
  | {
      state: "ready"
      shipping: number
      total: number
      currencyCode: string
      free: boolean
    }
  | { state: "pending" }

const PENDING: CheckoutQuote = { state: "pending" }

/**
 * Shipping from the cart when a method is already stored, otherwise from the
 * option the checkout action will add (`pickShippingOption`). Anything
 * unreadable is "pending": the button stays disabled.
 */
export function buildCheckoutQuote(
  cart: CartView,
  options: readonly StoreShippingOption[] | null
): CheckoutQuote {
  const total = cart.total
  if (!total) return PENDING
  if (cart.hasShippingMethod) {
    if (!cart.shippingTotal) return PENDING
    return {
      state: "ready",
      shipping: cart.shippingTotal.amount,
      total: total.amount,
      currencyCode: total.currencyCode,
      free: cart.shippingTotal.amount === 0,
    }
  }
  const option = options ? pickShippingOption(options) : null
  const shipping = option ? readMoney(option.amount, total.currencyCode) : null
  if (!shipping || shipping.amount < 0) return PENDING
  return {
    state: "ready",
    shipping: shipping.amount,
    total: Math.round((total.amount + shipping.amount) * 100) / 100,
    currencyCode: total.currencyCode,
    free: shipping.amount === 0,
  }
}
