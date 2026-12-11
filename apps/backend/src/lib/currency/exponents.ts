import { MedusaError } from "@medusajs/framework/utils"

/**
 * Minor-unit exponents (commerce-operations.md section 9.1, frozen v1).
 * A currency outside this table is unsupported: no default exponent is guessed.
 */
export const CURRENCY_EXPONENTS = {
  eur: 2,
  gbp: 2,
  sek: 2,
  pln: 2,
  chf: 2,
  jpy: 0,
} as const

export type SupportedCurrency = keyof typeof CURRENCY_EXPONENTS

export const SUPPORTED_CURRENCIES = Object.keys(
  CURRENCY_EXPONENTS
) as SupportedCurrency[]

export function isSupportedCurrency(
  value: unknown
): value is SupportedCurrency {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(CURRENCY_EXPONENTS, value)
  )
}

/** @throws MedusaError (INVALID_DATA, `unsupported_currency`) for a currency outside the table. */
export function exponentOf(currency: string): number {
  if (!isSupportedCurrency(currency)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "unsupported_currency"
    )
  }
  return CURRENCY_EXPONENTS[currency]
}

/**
 * Currency roles are typed apart (9.1): a supplier amount cannot be passed
 * where a storefront amount is expected without an explicit conversion.
 */
export const CURRENCY_ROLES = [
  "supplier",
  "storefront",
  "settlement",
  "reporting",
] as const
export type CurrencyRole = (typeof CURRENCY_ROLES)[number]

export type RoleMoney<R extends CurrencyRole> = {
  readonly role: R
  readonly amount_minor: number
  readonly currency: SupportedCurrency
}

export type SupplierMoney = RoleMoney<"supplier">
export type StorefrontMoney = RoleMoney<"storefront">
export type SettlementMoney = RoleMoney<"settlement">
export type ReportingMoney = RoleMoney<"reporting">
