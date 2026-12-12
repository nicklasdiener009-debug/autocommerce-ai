/**
 * Storefront support intake (AG-010-02). The route sits under /store, so
 * Medusa requires a publishable API key; the key's single sales channel is
 * the store (contract 2.3 until `store_profile` is on main).
 */

export const SUPPORT_CONTACT_PATH = "/store/ac/support/contact"

export { CONTACT_BODY_LIMIT } from "../../../../lib/support-intake/schema"

/** One answer for every accepted, throttled-by-honeypot or duplicate request. */
export const RECEIVED = { status: "received" } as const

/** The store of the publishable key: exactly one sales channel, else null. */
export function keyStore(req: unknown): string | null {
  const ids = (
    req as { publishable_key_context?: { sales_channel_ids?: unknown } }
  )?.publishable_key_context?.sales_channel_ids
  return Array.isArray(ids) && ids.length === 1 && typeof ids[0] === "string"
    ? ids[0]
    : null
}
