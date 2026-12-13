import { createHash } from "node:crypto"
import { createLimiter, envInt, windowSeconds } from "../../../lib/rate-limit"

/**
 * The checkout and order status limits (checkout-hardening.md section 4.2).
 * Shared through Redis across backend instances; env is read per request.
 */

/** Failed order status lookups per client IP (security review B-01). */
export const statusFailIpLimiter = createLimiter(() => ({
  name: "status_fail_ip",
  limit: envInt("STATUS_RATE_LIMIT", 30),
  windowSeconds: windowSeconds(),
  failMode: "closed",
}))

/** Failed order status lookups per order_ref (distributed token guessing). */
export const statusFailRefLimiter = createLimiter(() => ({
  name: "status_fail_ref",
  limit: envInt("STATUS_REF_RATE_LIMIT", 10),
  windowSeconds: windowSeconds(),
  failMode: "closed",
}))

/** Checkout start calls per cart (security review B-04). */
export const startCartLimiter = createLimiter(() => ({
  name: "start_cart",
  limit: envInt("START_RATE_LIMIT", 10),
  windowSeconds: windowSeconds(),
  failMode: "open",
}))

/** Checkout start calls per client IP: a high ceiling, never normal traffic. */
export const startIpLimiter = createLimiter(() => ({
  name: "start_ip",
  limit: envInt("START_IP_RATE_LIMIT", 300),
  windowSeconds: windowSeconds(),
  failMode: "open",
}))

/**
 * B135-03 velocity per buyer: checkout starts per e-mail (keyed by a hash,
 * never the address) within up to one hour. A ceiling for card-testing and
 * order flooding, far above a real buyer's retries. Fails open like the
 * other start limits: the post-payment risk screening still applies.
 */
export const startEmailLimiter = createLimiter(() => ({
  name: "start_email",
  limit: envInt("START_EMAIL_RATE_LIMIT", 20),
  windowSeconds: Math.min(
    envInt("START_EMAIL_RATE_WINDOW_SECONDS", 3600),
    3600
  ),
  failMode: "open",
}))

/** Failed double opt-in confirmations per client IP (SEC-0915-21). */
export const consentConfirmFailIpLimiter = createLimiter(() => ({
  name: "consent_confirm_fail_ip",
  limit: envInt("CONSENT_CONFIRM_RATE_LIMIT", 20),
  windowSeconds: windowSeconds(),
  failMode: "closed",
}))

/** One-way limiter key for a buyer e-mail (B135-03). */
export function buyerEmailKey(email: unknown): string {
  return createHash("sha256")
    .update(
      `ac-risk-email:v1:${String(email ?? "")
        .trim()
        .toLowerCase()}`,
      "utf8"
    )
    .digest("hex")
}
