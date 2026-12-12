import { MedusaError } from "@medusajs/framework/utils"

/**
 * Raised by deletePayment/updatePayment when Stripe already shows the
 * Checkout Session paid or processing. The start route answers it with
 * `409 { code: "payment_pending" }` (first-shopping-journey.md section 5).
 */
export const PAYMENT_PENDING_CODE = "payment_pending"
export const PAYMENT_PENDING_MESSAGE =
  "A payment for this cart is already being confirmed"

export function paymentPendingError() {
  return new MedusaError(
    MedusaError.Types.NOT_ALLOWED,
    PAYMENT_PENDING_MESSAGE,
    PAYMENT_PENDING_CODE
  )
}

/**
 * Medusa workflows may rethrow a step error as a new Error that keeps only the
 * message, so match the code first and the exact message second.
 */
export function isPaymentPendingError(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null
  return (
    err?.code === PAYMENT_PENDING_CODE ||
    err?.message === PAYMENT_PENDING_MESSAGE
  )
}

/**
 * True when a Checkout Session must not be replaced: Stripe shows it complete
 * (paid, or an async payment still processing). An async payment that already
 * failed may be replaced.
 */
export function paymentInFlight(session: {
  status?: string | null
  payment_status?: string | null
  payment_intent?: unknown
}): boolean {
  if (session.status !== "complete") {
    return false
  }
  const pi = session.payment_intent as { status?: string } | null | undefined
  const asyncFailed =
    session.payment_status === "unpaid" &&
    typeof pi === "object" &&
    pi !== null &&
    (pi.status === "requires_payment_method" || pi.status === "canceled")
  return !asyncFailed
}

/**
 * F-04: the payment provider cannot be used because it is not configured
 * (no TEST secret key, no storefront URL, provider not registered or not
 * enabled in the cart's region). The start route answers it with
 * `503 { code: "payment_unavailable" }` and logs only the reason code below,
 * never a key value.
 */
export const PAYMENT_NOT_CONFIGURED_CODE = "payment_not_configured"
export const PAYMENT_UNAVAILABLE_CODE = "payment_unavailable"
export const PAYMENT_UNAVAILABLE_MESSAGE =
  "Payment is not available right now; please try again later"
export const STRIPE_NOT_CONFIGURED_MESSAGE = "Stripe Checkout is not configured"

export function paymentNotConfiguredError(detail?: string) {
  return new MedusaError(
    MedusaError.Types.INVALID_DATA,
    detail
      ? `${STRIPE_NOT_CONFIGURED_MESSAGE} (${detail})`
      : STRIPE_NOT_CONFIGURED_MESSAGE,
    PAYMENT_NOT_CONFIGURED_CODE
  )
}

/**
 * Medusa's own refusals when the provider is missing: not registered in the
 * payment module, or not enabled in the region (Medusa 2.x messages).
 */
const PROVIDER_MISSING = [
  /^Payment provider \S+ is not enabled in the cart's region/,
  /^\s*Unable to retrieve the payment provider with id: /,
]

/**
 * Like isPaymentPendingError: a workflow may rethrow a step error keeping only
 * the message, so match the code first and the message second.
 */
export function isPaymentNotConfiguredError(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null
  if (err?.code === PAYMENT_NOT_CONFIGURED_CODE) {
    return true
  }
  const message = typeof err?.message === "string" ? err.message : ""
  return (
    message.startsWith(STRIPE_NOT_CONFIGURED_MESSAGE) ||
    PROVIDER_MISSING.some((re) => re.test(message))
  )
}
