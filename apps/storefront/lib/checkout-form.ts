// Checkout details form (contract section 5). Client-side checks are hints
// only; the backend validates again and its error codes win.
import type { Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import type { CheckoutErrorCode } from "./medusa/types"

export const checkoutFields = [
  "email",
  "first_name",
  "last_name",
  "address_1",
  "address_2",
  "postal_code",
  "city",
] as const
export type CheckoutField = (typeof checkoutFields)[number]

/** Hidden field: the total the page showed, in cents. */
export const SHOWN_TOTAL_FIELD = "shown_total_cents"

export const optionalFields: readonly CheckoutField[] = ["address_2"]

export type CheckoutValues = Record<CheckoutField, string>
export type FieldErrorKey = keyof Pick<
  Dictionary["checkout"]["errors"],
  "required" | "invalid_email" | "invalid_postal_code"
>
export type FormErrorKey = keyof Dictionary["checkout"]["errors"]

export const MAX_LENGTH: Record<CheckoutField, number> = {
  email: 254,
  first_name: 100,
  last_name: 100,
  address_1: 200,
  address_2: 200,
  postal_code: 10,
  city: 100,
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const postalCodePattern: Record<Locale, RegExp> = {
  nl: /^[1-9][0-9]{3} ?[A-Za-z]{2}$/,
  de: /^[0-9]{5}$/,
}
/** Same rules as `postalCodePattern`, as an HTML `pattern` attribute. */
export const postalCodeHtmlPattern: Record<Locale, string> = {
  nl: "[1-9][0-9]{3} ?[A-Za-z]{2}",
  de: "[0-9]{5}",
}

export function normalisePostalCode(value: string, locale: Locale): string {
  const trimmed = value.trim()
  if (locale === "nl") {
    const compact = trimmed.replace(/\s+/g, "").toUpperCase()
    return compact.length === 6
      ? `${compact.slice(0, 4)} ${compact.slice(4)}`
      : trimmed
  }
  return trimmed
}

export interface ParsedCheckout {
  values: CheckoutValues
  fieldErrors: Partial<Record<CheckoutField, FieldErrorKey>>
}

export function parseCheckoutForm(
  input: { get(name: string): unknown },
  locale: Locale
): ParsedCheckout {
  const values = {} as CheckoutValues
  for (const field of checkoutFields) {
    const raw = input.get(field)
    values[field] =
      typeof raw === "string" ? raw.trim().slice(0, MAX_LENGTH[field]) : ""
  }
  values.email = values.email.toLowerCase()
  values.postal_code = normalisePostalCode(values.postal_code, locale)

  const fieldErrors: ParsedCheckout["fieldErrors"] = {}
  for (const field of checkoutFields) {
    if (!optionalFields.includes(field) && values[field] === "") {
      fieldErrors[field] = "required"
    }
  }
  if (!fieldErrors.email && !EMAIL.test(values.email)) {
    fieldErrors.email = "invalid_email"
  }
  if (
    !fieldErrors.postal_code &&
    !postalCodePattern[locale].test(values.postal_code)
  ) {
    fieldErrors.postal_code = "invalid_postal_code"
  }
  return { values, fieldErrors }
}

const KNOWN_CODES: readonly CheckoutErrorCode[] = [
  "invalid_cart",
  "cart_completed",
  "missing_field",
  "invalid_email",
  "invalid_address",
  "unsupported_country",
  "item_unavailable",
  "no_shipping_method",
  "payment_pending",
  "price_changed",
  "below_store_price",
  "rate_limited",
  "store_not_active",
  "store_misconfigured",
  "product_not_available",
]

/** Map a backend `{ code }` to the message key and, if any, the field it marks. */
export function mapBackendError(code: string | null | undefined): {
  formError: FormErrorKey
  field?: CheckoutField
} {
  if (code && (KNOWN_CODES as readonly string[]).includes(code)) {
    const known = code as CheckoutErrorCode
    if (known === "invalid_email") return { formError: known, field: "email" }
    return { formError: known }
  }
  return { formError: "generic" }
}

/**
 * The message for an outage during checkout. Checkout start answers
 * 503 `payment_unavailable` when payments cannot be taken (F-04): that gets
 * its own message, every other outage the general "shop not reachable".
 */
export function unavailableFormError(
  code: string | null | undefined
): FormErrorKey {
  return code === "payment_unavailable"
    ? "payment_unavailable"
    : "backend_unavailable"
}

export type CheckoutFormState = {
  values: Partial<CheckoutValues>
  fieldErrors: Partial<Record<CheckoutField, FieldErrorKey>>
  formError: FormErrorKey | null
}

export const emptyCheckoutState: CheckoutFormState = {
  values: {},
  fieldErrors: {},
  formError: null,
}

/** Only Stripe-hosted Checkout URLs are followed (no open redirect). */
export function isStripeCheckoutUrl(url: unknown): url is string {
  if (typeof url !== "string") return false
  try {
    const parsed = new URL(url)
    return (
      parsed.protocol === "https:" && parsed.hostname === "checkout.stripe.com"
    )
  } catch {
    return false
  }
}
