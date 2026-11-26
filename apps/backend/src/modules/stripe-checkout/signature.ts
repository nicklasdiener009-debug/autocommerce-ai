import Stripe from "stripe"

export class WebhookSignatureError extends Error {
  constructor(reason: string) {
    super(`Stripe webhook signature check failed: ${reason}`)
    this.name = "WebhookSignatureError"
  }
}

/** Stripe's default tolerance; enforced at ingress (middleware). */
export const INGRESS_TOLERANCE_SECONDS = 300
/**
 * The worker re-verifies after Medusa's 5 s delay and up to 3 retries, so it
 * allows up to an hour (first-shopping-journey.md section 6).
 */
export const WORKER_TOLERANCE_SECONDS = 3600

/**
 * Verifies the `stripe-signature` header over the exact raw request body.
 * Throws WebhookSignatureError; the message never contains the payload.
 */
export function verifyStripeEvent(
  rawBody: Buffer | string | undefined,
  signature: string | string[] | undefined,
  secret: string | undefined,
  toleranceSeconds = INGRESS_TOLERANCE_SECONDS
): Stripe.Event {
  if (!secret) {
    throw new WebhookSignatureError("webhook secret not configured")
  }
  if (!rawBody || (typeof rawBody !== "string" && !Buffer.isBuffer(rawBody))) {
    throw new WebhookSignatureError("missing raw body")
  }
  if (!signature || Array.isArray(signature)) {
    throw new WebhookSignatureError("missing or repeated signature header")
  }
  try {
    return Stripe.webhooks.constructEvent(
      rawBody,
      signature,
      secret,
      toleranceSeconds
    )
  } catch {
    throw new WebhookSignatureError("invalid signature")
  }
}
