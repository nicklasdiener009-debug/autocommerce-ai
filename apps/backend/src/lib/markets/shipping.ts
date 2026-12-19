/**
 * Shipping rates (owner decision D-045, 2026-12-12, delegated: "you decide
 * everything"): NL EUR 4.95, DE EUR 5.95, VAT included (the regions are tax
 * inclusive, so Medusa takes the VAT out of this amount at the market's rate),
 * free from EUR 50.00 order value after discounts, carrier-neutral (the
 * manual fulfilment provider, no carrier named, no delivery promise).
 * One source for the seed, the product feed and the storefront hint.
 * Amounts are integer minor units (cents).
 */
export type ShippingRate = {
  amount_minor: number
  free_from_minor: number
  /** B172-06: only an enabled rate makes the market purchasable. */
  enabled: boolean
}

export const SHIPPING_RATES = {
  nl: { amount_minor: 495, free_from_minor: 5000, enabled: true },
  de: { amount_minor: 595, free_from_minor: 5000, enabled: true },
} as const satisfies Record<string, ShippingRate>

export type ShippingCountry = keyof typeof SHIPPING_RATES

/**
 * B172-06: fail closed. A market is purchasable only with a configured AND
 * enabled shipping rate. Every other country code is not (rates beyond NL and
 * DE are still GUESS proposals, docs/operations/shipping-rates-proposal.md).
 */
export type MarketBlockReason = "no_shipping_rate" | "shipping_rate_disabled"

export const MARKET_NOT_PURCHASABLE_CODE = "market_not_purchasable"

export function marketBlockReason(
  country: string,
  rates: Readonly<Record<string, ShippingRate>> = SHIPPING_RATES
): MarketBlockReason | null {
  const rate = Object.prototype.hasOwnProperty.call(rates, country)
    ? rates[country]
    : undefined
  if (!rate) return "no_shipping_rate"
  return rate.enabled === true ? null : "shipping_rate_disabled"
}

export function isMarketPurchasable(
  country: unknown,
  rates: Readonly<Record<string, ShippingRate>> = SHIPPING_RATES
): boolean {
  return (
    typeof country === "string" &&
    marketBlockReason(country.trim().toLowerCase(), rates) === null
  )
}

/** Type code of the real option; `demo-test` marks a demo option (validation). */
export const SHIPPING_TYPE_CODE = "standard"

/** Shipping price in cents for an order value (after discounts, VAT included). */
export function shippingPriceMinor(
  country: ShippingCountry,
  order_value_minor: number
): number {
  const r = SHIPPING_RATES[country]
  return order_value_minor >= r.free_from_minor ? 0 : r.amount_minor
}

/** "4.95" from 495: Medusa v2 stores prices in major units. */
export const majorUnits = (minor: number): number => minor / 100

type PriceRule = { attribute: string; operator: "gte"; value: number }
type PriceInput =
  | { currency_code: string; amount: number; rules?: PriceRule[] }
  | { region_id: string; amount: number; rules?: PriceRule[] }

/**
 * Price rows of the option of one market: the rate, plus a 0 price that
 * applies from the free-shipping threshold (rule on the cart's `item_total`,
 * major units). The EUR row without region is a fallback at the dearer rate,
 * so a missing region can never underprice.
 */
export function shippingOptionPrices(
  country: ShippingCountry,
  region_id: string
): PriceInput[] {
  const r = SHIPPING_RATES[country]
  const free = {
    attribute: "item_total",
    operator: "gte" as const,
    value: majorUnits(r.free_from_minor),
  }
  const fallback = Math.max(
    ...Object.values(SHIPPING_RATES).map((x) => x.amount_minor)
  )
  return [
    { currency_code: "eur", amount: majorUnits(fallback) },
    { currency_code: "eur", amount: 0, rules: [free] },
    { region_id, amount: majorUnits(r.amount_minor) },
    { region_id, amount: 0, rules: [free] },
  ]
}
