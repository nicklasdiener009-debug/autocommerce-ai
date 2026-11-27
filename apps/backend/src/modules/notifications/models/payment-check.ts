import { model } from "@medusajs/framework/utils"

/**
 * Last Stripe lookup per Medusa payment session by the unreconciled-payment
 * detection job (security review S3-06). `final` sessions (expired, failed or
 * not bound) are never looked up again; pending ones are re-checked with
 * backoff (RECHECK_SECONDS). Identifiers and outcome codes only.
 */
const PaymentCheck = model.define("ac_payment_check", {
  /** Medusa payment session ID. */
  id: model.text().primaryKey(),
  outcome: model.text(),
  final: model.boolean().default(false),
  /** Number of lookups so far; sets the re-check backoff. */
  checks: model.number().default(0),
  checked_at: model.dateTime(),
})

export default PaymentCheck
