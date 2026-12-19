/**
 * B141-01: the checkout uses one shipping quote (lib/markets/eu-shipping.ts)
 * from the cart to the ledger. Medusa prices the cart's shipping method from
 * the option's price rows (seeded from the same table); the start route
 * compares that method with quoteShipping before any money moves, so the cart
 * options, the cart total, the Stripe amount, the order Medusa creates from the
 * cart and the ledger's capture reference all carry the quoted shipping price.
 *
 * Order value for the threshold: the cart's item_total (items after
 * discounts, VAT included), as D-045 defines "order value".
 * VAT on shipping: one rule, vatInGrossMinor on the shipping actually charged
 * (method total, after any shipping promotion), at the country's vat_bp.
 */
import { toCents } from "../../modules/stripe-checkout/money"
import {
  EU_SHIPPING,
  quoteShipping,
  vatInGrossMinor,
  type ShippingQuote,
} from "../markets/eu-shipping"

/** Cart fields checkShippingQuote reads (add to the start route's cart read). */
export const SHIPPING_QUOTE_CART_FIELDS = [
  "item_total",
  "shipping_methods.id",
  "shipping_methods.amount",
  "shipping_methods.total",
  "shipping_methods.tax_total",
] as const

export type ShippingQuoteCheck =
  | { ok: true; quote: Extract<ShippingQuote, { ok: true }> }
  | Extract<ShippingQuote, { ok: false }>
  | {
      ok: false
      code: "shipping_price_changed" | "shipping_vat_mismatch"
      expected_minor: number
      actual_minor: number
    }

/** Cents of a Medusa amount; a missing amount counts as 0 (fails a non-zero quote). */
function cents(v: unknown): number {
  return v === null || v === undefined ? 0 : toCents(v as never)
}

/**
 * Compares the cart's one shipping method with the quote for `country`.
 * Never trusts a client value: everything is read from the cart Medusa holds.
 */
export function checkShippingQuote(
  cart: any,
  country: string
): ShippingQuoteCheck {
  const quote = quoteShipping(country, cents(cart?.item_total))
  if (!quote.ok) {
    return quote
  }
  const method = cart?.shipping_methods?.[0]
  const amount = cents(method?.amount)
  if (amount !== quote.price_minor) {
    return {
      ok: false,
      code: "shipping_price_changed",
      expected_minor: quote.price_minor,
      actual_minor: amount,
    }
  }
  const charged = cents(method?.total ?? method?.amount)
  const expectedVat = vatInGrossMinor(
    charged,
    EU_SHIPPING[quote.country].vat_bp
  )
  const vat = cents(method?.tax_total)
  if (vat !== expectedVat) {
    return {
      ok: false,
      code: "shipping_vat_mismatch",
      expected_minor: expectedVat,
      actual_minor: vat,
    }
  }
  return { ok: true, quote }
}
