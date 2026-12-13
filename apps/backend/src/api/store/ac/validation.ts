import { z } from "@medusajs/framework/zod"

/** Checkout start error codes (first-shopping-journey.md section 5). */
export type CheckoutErrorCode =
  | "invalid_cart"
  | "cart_completed"
  | "missing_field"
  | "invalid_email"
  | "invalid_address"
  | "unsupported_country"
  | "item_unavailable"
  | "no_shipping_method"
  | "below_store_price"
  | "shipping_unavailable"

export class CheckoutError extends Error {
  constructor(
    public readonly code:
      CheckoutErrorCode | "payment_pending" | "store_not_active",
    message: string,
    public readonly status = 400,
    /** Customer-facing text per language (B141-01: unsupported country). */
    public readonly messages?: { en: string; nl: string; de: string }
  ) {
    super(message)
    this.name = "CheckoutError"
  }
}

export const MAX_LINE_QUANTITY = 10

export const emailSchema = z.email().max(254)

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    // letters, digits, spaces and common address punctuation; no control chars
    .regex(/^[\p{L}\p{M}\p{N} .,'’\-/#&()]+$/u)

export const addressSchema = z.object({
  first_name: text(100),
  last_name: text(100),
  address_1: text(200),
  address_2: z.union([text(200), z.literal("")]).nullish(),
  postal_code: z
    .string()
    .trim()
    .min(3)
    .max(10)
    .regex(/^[A-Za-z0-9 ]+$/),
  city: text(100),
  country_code: z.string().trim().toLowerCase().length(2),
})

export const REQUIRED_ADDRESS_FIELDS = [
  "first_name",
  "last_name",
  "address_1",
  "postal_code",
  "city",
  "country_code",
] as const

/** NL: 1234 AB; DE, FR: 5 digits; BE: 4 digits (1000-9999). */
export function postalCodeValid(country: string, postal: string): boolean {
  const p = postal.trim()
  if (country === "nl") {
    return /^[1-9][0-9]{3} ?[A-Za-z]{2}$/.test(p)
  }
  if (country === "de" || country === "fr") {
    return /^[0-9]{5}$/.test(p)
  }
  if (country === "be") {
    return /^[1-9][0-9]{3}$/.test(p)
  }
  return false
}

type AddressLike = Record<string, unknown> | null | undefined

/**
 * Validates one address. Returns the error code to raise, or null when valid.
 */
export function addressProblem(
  address: AddressLike,
  regionCountry: string
): { code: CheckoutErrorCode; message: string } | null {
  if (!address) {
    return { code: "missing_field", message: "Address is missing" }
  }
  for (const field of REQUIRED_ADDRESS_FIELDS) {
    const v = address[field]
    if (typeof v !== "string" || v.trim() === "") {
      return {
        code: "missing_field",
        message: `Address field ${field} is missing`,
      }
    }
  }
  const country = String(address.country_code).toLowerCase()
  if (country !== regionCountry) {
    return {
      code: "unsupported_country",
      message: "Address country must match the market",
    }
  }
  const parsed = addressSchema.safeParse(address)
  if (
    !parsed.success ||
    !postalCodeValid(country, String(address.postal_code))
  ) {
    return { code: "invalid_address", message: "Address is not valid" }
  }
  return null
}

const COMPARED = [
  "first_name",
  "last_name",
  "address_1",
  "address_2",
  "postal_code",
  "city",
  "country_code",
]

export function sameAddress(a: AddressLike, b: AddressLike): boolean {
  if (!a || !b) {
    return false
  }
  const norm = (v: unknown) =>
    typeof v === "string" ? v.trim().toLowerCase() : ""
  return COMPARED.every((k) => norm(a[k]) === norm(b[k]))
}
