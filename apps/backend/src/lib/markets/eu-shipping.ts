/**
 * EU shipping table (B140-02): all 27 member states, one source for rates,
 * free-shipping threshold and the VAT contained in the shipping price.
 * Only countries with `enabled: true` may be sold to; today that is NL and DE
 * (D-045, same numbers as SHIPPING_RATES). Every other row is a PROPOSAL
 * (GUESS: rates and VAT rates need accountant/owner confirmation before a
 * market is switched on). Amounts are integer cents, VAT included.
 */
import { SHIPPING_RATES } from "./shipping"

export type EuShippingRow = {
  amount_minor: number
  free_from_minor: number
  /** Standard VAT rate in basis points (2100 = 21%), applied to shipping. */
  vat_bp: number
  enabled: boolean
}

const row = (amount_minor: number, vat_bp: number): EuShippingRow => ({
  amount_minor,
  free_from_minor: 5000,
  vat_bp,
  enabled: false,
})

export const EU_SHIPPING: Readonly<Record<string, EuShippingRow>> = {
  nl: { ...SHIPPING_RATES.nl, vat_bp: 2100, enabled: true },
  de: { ...SHIPPING_RATES.de, vat_bp: 1900, enabled: true },
  at: row(695, 2000),
  be: row(695, 2100),
  bg: row(1295, 2000),
  hr: row(1195, 2500),
  cy: row(1495, 1900),
  cz: row(995, 2100),
  dk: row(995, 2500),
  ee: row(1195, 2400),
  fi: row(1195, 2550),
  fr: row(795, 2000),
  gr: row(1295, 2400),
  hu: row(995, 2700),
  ie: row(1195, 2300),
  it: row(895, 2200),
  lv: row(1195, 2100),
  lt: row(1095, 2100),
  lu: row(695, 1700),
  mt: row(1495, 1800),
  pl: row(795, 2300),
  pt: row(995, 2300),
  ro: row(1195, 2100),
  sk: row(995, 2300),
  si: row(995, 2200),
  es: row(895, 2100),
  se: row(1095, 2500),
}

export const EU_COUNTRY_CODES = Object.keys(EU_SHIPPING)

export type ShippingQuote =
  | { ok: true; country: string; price_minor: number; vat_minor: number }
  | {
      ok: false
      code: "unsupported_country"
      message: { en: string; nl: string; de: string }
    }

/** Refusal text for a country we do not ship to (also used by checkout start). */
export const SHIPPING_REFUSAL = {
  en: "We cannot ship to this country yet.",
  nl: "Wij kunnen nog niet naar dit land verzenden.",
  de: "Wir liefern noch nicht in dieses Land.",
}

/** VAT contained in a gross amount (cents), rounded half up. */
export function vatInGrossMinor(gross_minor: number, vat_bp: number): number {
  return Math.round((gross_minor * vat_bp) / (10000 + vat_bp))
}

/**
 * Quote for a country and an order value (after discounts, VAT included).
 * Unknown, non-EU or not yet enabled countries are refused, never defaulted.
 */
export function quoteShipping(
  country: string,
  order_value_minor: number
): ShippingQuote {
  const code = String(country ?? "").toLowerCase()
  const r = Object.prototype.hasOwnProperty.call(EU_SHIPPING, code)
    ? EU_SHIPPING[code]
    : undefined
  if (!r || !r.enabled) {
    return { ok: false, code: "unsupported_country", message: SHIPPING_REFUSAL }
  }
  const price = order_value_minor >= r.free_from_minor ? 0 : r.amount_minor
  return {
    ok: true,
    country: code,
    price_minor: price,
    vat_minor: vatInGrossMinor(price, r.vat_bp),
  }
}
