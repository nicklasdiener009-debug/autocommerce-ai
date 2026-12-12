import type { Locale } from "@/i18n/config"
import type { StoreShippingOption } from "./medusa/types"

/**
 * Free-shipping threshold per market in cents (D-045). A copy of the
 * backend's `SHIPPING_RATES[*].free_from_minor`
 * (apps/backend/src/lib/markets/shipping.ts): the apps share no code, so
 * `__tests__/free-shipping-threshold.test.ts` fails when the two drift.
 */
export const FREE_SHIPPING_FROM_MINOR: Readonly<Record<Locale, number>> = {
  nl: 5000,
  de: 5000,
}

/**
 * Flat shipping fee per market in cents, VAT included (D-045). A copy of the
 * backend's `SHIPPING_RATES[*].amount_minor`; the drift test covers it too.
 */
export const SHIPPING_FEE_MINOR: Readonly<Record<Locale, number>> = {
  nl: 495,
  de: 595,
}

function amountText(minor: number, locale: Locale): string {
  if (minor % 100 === 0) return String(minor / 100)
  const text = (minor / 100).toFixed(2)
  return locale === "nl" || locale === "de" ? text.replace(".", ",") : text
}

/** The threshold as the hint shows it: "50", or "49,50" / "49.50" with cents. */
export function freeShippingAmount(locale: Locale): string {
  return amountText(FREE_SHIPPING_FROM_MINOR[locale], locale)
}

/** The flat fee as help pages show it: "4,95". */
export function shippingFeeAmount(locale: Locale): string {
  return amountText(SHIPPING_FEE_MINOR[locale], locale)
}

/**
 * The option the checkout adds: the cheapest one with a readable amount, ties
 * broken by id so the choice never depends on the API's list order. When no
 * option has a readable amount the lowest id wins (one option is the normal
 * case today). Returns null for an empty list.
 */
export function pickShippingOption(
  options: readonly StoreShippingOption[]
): StoreShippingOption | null {
  if (options.length === 0) return null
  const amount = (o: StoreShippingOption) =>
    typeof o.amount === "number" && Number.isFinite(o.amount) && o.amount >= 0
      ? o.amount
      : Number.POSITIVE_INFINITY
  return [...options].sort((a, b) => {
    const d = amount(a) - amount(b)
    if (d !== 0 && !Number.isNaN(d)) return d < 0 ? -1 : 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })[0]
}
