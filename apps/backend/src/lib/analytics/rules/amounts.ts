import { MedusaError } from "@medusajs/framework/utils"

/** Integer minor units as a decimal string; no sign for amounts that cannot be negative. */
const NON_NEGATIVE = /^(0|[1-9]\d*)$/
const SIGNED = /^(0|-?[1-9]\d*)$/

export const invalid = (message: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, message)

/** Parses a non-negative integer amount; throws INVALID_DATA otherwise. */
export function amount(value: string, field: string): bigint {
  if (!NON_NEGATIVE.test(value)) {
    throw invalid(`${field} must be a non-negative integer string`)
  }
  return BigInt(value)
}

/** Parses a signed integer amount (a contribution can be negative). */
export function signedAmount(value: string, field: string): bigint {
  if (!SIGNED.test(value)) {
    throw invalid(`${field} must be an integer string`)
  }
  return BigInt(value)
}

/** A positive whole number of units. */
export function quantity(value: number): bigint {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw invalid("quantity must be a positive integer")
  }
  return BigInt(value)
}
