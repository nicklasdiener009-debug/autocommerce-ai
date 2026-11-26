import { localeTag, type Locale } from "@/i18n/config"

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
  if (amount === null || amount === undefined || amount === "") return null
  const value = typeof amount === "number" ? amount : Number(amount)
  if (!Number.isFinite(value) || !currencyCode) return null
  return new Intl.NumberFormat(localeTag[locale], {
    style: "currency",
    currency: currencyCode.toUpperCase(),
  }).format(value)
}
