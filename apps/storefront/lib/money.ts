import { localeTag, type Locale } from "@/i18n/config"

/** Preserve a missing Store API price as unavailable throughout the view models. */
export function readMoney(
  amount: number | string | null | undefined,
  currencyCode: string | null | undefined
) {
  if (
    (typeof amount !== "number" && typeof amount !== "string") ||
    (typeof amount === "string" && !amount.trim()) ||
    typeof currencyCode !== "string" ||
    currencyCode.toUpperCase() !== "EUR"
  ) {
    return null
  }
  const value = Number(amount)
  return Number.isFinite(value) ? { amount: value, currencyCode } : null
}

/**
 * An amount in whole cents, rounded as `formatMoney` shows it. Only to compare
 * the total a customer saw with the current one, never to compute an amount.
 */
export function shownCents(
  amount: number | string | null | undefined,
  currencyCode: string | null | undefined
): number | null {
  const money = readMoney(amount, currencyCode)
  return money ? Number(money.amount.toFixed(2).replace(".", "")) : null
}

/**
 * Format a backend amount for display. Display only: never use the result, or
 * this function, to compute a payable amount (contract section 1.2).
 * Medusa v2 Store API amounts are major units (e.g. 19.99 EUR).
 */
export function formatMoney(
  amount: number | string | null | undefined,
  currencyCode: string | null | undefined,
  locale: Locale
): string | null {
  const money = readMoney(amount, currencyCode)
  if (!money) return null
  return new Intl.NumberFormat(localeTag[locale], {
    style: "currency",
    currency: money.currencyCode.toUpperCase(),
  }).format(money.amount)
}
