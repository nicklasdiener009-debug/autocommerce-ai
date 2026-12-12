import { createLimiter, envInt } from "../rate-limit"

/**
 * Contact form limits (AG-010-02). Shared through Redis across backend
 * instances, env read per request, fail closed: when the store is down the
 * form refuses rather than accepting unthrottled traffic.
 */

export const contactWindowSeconds = () =>
  envInt("SUPPORT_CONTACT_WINDOW_SECONDS", 600)

/** Every contact request per client IP, counted before validation. */
export const contactIpLimiter = createLimiter(() => ({
  name: "support_contact_ip",
  limit: envInt("SUPPORT_CONTACT_IP_RATE_LIMIT", 10),
  windowSeconds: contactWindowSeconds(),
  failMode: "closed",
}))

/** Valid contact requests per reply-address hash (never the address itself). */
export const contactEmailLimiter = createLimiter(() => ({
  name: "support_contact_email",
  limit: envInt("SUPPORT_CONTACT_EMAIL_RATE_LIMIT", 3),
  windowSeconds: contactWindowSeconds(),
  failMode: "closed",
}))

/**
 * Valid contact requests per store (AG-015-38): a ceiling that a flood from
 * many IPs and addresses cannot pass, so a store's support queue (and the
 * classifier behind it) stays usable.
 */
export const contactStoreLimiter = createLimiter(() => ({
  name: "support_contact_store",
  limit: envInt("SUPPORT_CONTACT_STORE_RATE_LIMIT", 100),
  windowSeconds: contactWindowSeconds(),
  failMode: "closed",
}))
