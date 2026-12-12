import { createHash } from "node:crypto"

/**
 * Sender check (contract 5.4 amendment, AG-010-04 round 4). A case keeps
 * only a hash of the sender's e-mail address, never the address. When an
 * order verifies, the order's e-mail is hashed the same way and compared:
 * a mismatch escalates `identity_uncertain` (someone may be asking about
 * another person's order).
 */
export function emailHash(email: unknown): string | null {
  if (typeof email !== "string") return null
  const e = email.trim().toLowerCase()
  if (!e || !e.includes("@")) return null
  return createHash("sha256").update(e).digest("hex")
}

/** null when either side is unknown; otherwise whether the hashes match. */
export function senderMatchesOrder(
  sender_email_hash: string | null,
  order_email_hash: string | null
): boolean | null {
  if (!sender_email_hash || !order_email_hash) return null
  return sender_email_hash === order_email_hash
}
