/**
 * Privacy request rules (AG-010-02, owner prompt sections 28 and 37;
 * commerce-operations.md 5.x DRAFT). Pure values and checks; storage lives in
 * the service.
 *
 * A privacy request (access, deletion, correction) is recorded with a due
 * date 30 days after receipt. Identity is verified only through a guest
 * order reference and access token (`order_access.resolveAccess`, contract
 * 5.2); an e-mail address or a claim in the text never verifies. Work starts
 * only on a verified request. Orders, payments and invoices are never deleted
 * automatically (legal retention); deletion erases only the contact data this
 * module holds.
 */

export const PRIVACY_KINDS = ["access", "deletion", "correction"] as const
export type PrivacyKind = (typeof PRIVACY_KINDS)[number]

export const PRIVACY_STATUSES = [
  "received",
  "verified",
  "in_progress",
  "completed",
  "rejected",
] as const
export type PrivacyStatus = (typeof PRIVACY_STATUSES)[number]

export const TERMINAL_STATUSES: readonly PrivacyStatus[] = [
  "completed",
  "rejected",
]

export const PRIVACY_IDENTITY_STATES = [
  "none",
  "verified_order_token",
  "failed",
] as const
export type PrivacyIdentityState = (typeof PRIVACY_IDENTITY_STATES)[number]

export const REJECT_REASONS = [
  "identity_not_verified",
  "duplicate",
  "not_applicable",
  "withdrawn",
] as const
export type RejectReason = (typeof REJECT_REASONS)[number]

export const RESOLUTIONS = [
  "export_provided",
  "contact_data_erased",
  "corrected",
  "nothing_to_correct",
] as const
export type Resolution = (typeof RESOLUTIONS)[number]

/** Which resolutions close which kind. */
export const RESOLUTIONS_BY_KIND: Record<PrivacyKind, readonly Resolution[]> = {
  access: ["export_provided"],
  deletion: ["contact_data_erased"],
  correction: ["corrected", "nothing_to_correct"],
}

export const ACK_STATUSES = ["pending", "sent", "not_sent"] as const
export type AckStatus = (typeof ACK_STATUSES)[number]

/** Days between receipt and the due date (GDPR art. 12(3): one month). */
export const DUE_DAYS = 30

/** Failed verifications after which a request can only be rejected. */
export const MAX_VERIFICATION_FAILURES = 3

/** Kept in every completed request: what is deliberately not deleted. */
export const RETENTION_NOTE =
  "Orders, payments, refunds and invoices are kept for the legal retention period and are never deleted automatically. Support case messages are not redacted by this workflow."

/**
 * Retention note of a completed deletion (SEC-W2-05, IR-W2-50): states
 * exactly what `eraseRequester` redacts in the support module.
 */
export const ERASURE_RETENTION_NOTE =
  "Orders, payments, refunds and invoices are kept for the legal retention period and are never deleted automatically. In this store's support cases of the requester (cases from the contact form and cases recorded with the requester's address), the bodies of inbound messages and of unapproved reply drafts were redacted, deleted rows included, and the sender address hash was cleared. Staff notes, approved replies, reject reason codes and case history are kept."

/** The retention note recorded for a resolution. */
export function retentionNote(resolution: string): string {
  return resolution === "contact_data_erased"
    ? ERASURE_RETENTION_NOTE
    : RETENTION_NOTE
}

export const MAX_DETAILS_CHARS = 5_000

export const ACTOR_TYPES = ["admin", "system", "agent"] as const
export type PrivacyActor = {
  type: (typeof ACTOR_TYPES)[number]
  id: string
}

export class PrivacyRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409,
    message: string
  ) {
    super(message)
    this.name = "PrivacyRequestError"
  }
}

export const ID = /^[A-Za-z0-9_-]{1,128}$/
/** Lowercase hex SHA-256 HMAC of the normalised address. */
export const EMAIL_HASH = /^[a-f0-9]{64}$/
const EMAIL =
  /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,251}\.[a-z]{2,63}$/i

export const bad = (field: string, why = "is invalid") =>
  new PrivacyRequestError("invalid_request", 400, `${field} ${why}`)

export function requireId(v: unknown, field: string): string {
  if (typeof v !== "string" || !ID.test(v)) throw bad(field)
  return v
}

export function requireOneOf<T extends string>(
  v: unknown,
  list: readonly T[],
  field: string
): T {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v))
    throw bad(field)
  return v as T
}

export function requireActor(a: unknown): PrivacyActor {
  const x = a as Partial<PrivacyActor> | null
  if (
    !x ||
    typeof x.type !== "string" ||
    !(ACTOR_TYPES as readonly string[]).includes(x.type) ||
    typeof x.id !== "string" ||
    x.id.length < 1 ||
    x.id.length > 200
  )
    throw bad("actor")
  return { type: x.type as PrivacyActor["type"], id: x.id }
}

/** Decisions (start, complete, reject, export) need a signed-in admin user (contract 2.2). */
export function requireAdmin(a: unknown): PrivacyActor {
  const x = requireActor(a)
  if (x.type !== "admin")
    throw new PrivacyRequestError(
      "forbidden",
      403,
      "only an admin user can decide a privacy request"
    )
  return x
}

export function requireEmail(v: unknown, field = "email"): string {
  if (typeof v !== "string") throw bad(field)
  const e = v.trim().toLowerCase()
  if (e.length > 254 || !EMAIL.test(e)) throw bad(field)
  return e
}

export function requireEmailHash(v: unknown): string {
  if (typeof v !== "string" || !EMAIL_HASH.test(v)) throw bad("email_hash")
  return v
}

/** Receipt plus DUE_DAYS calendar days (UTC). */
export function dueDate(received: Date): Date {
  return new Date(received.getTime() + DUE_DAYS * 24 * 60 * 60 * 1000)
}

/** Allowed status moves. */
const MOVES: Record<PrivacyStatus, readonly PrivacyStatus[]> = {
  received: ["verified", "rejected"],
  verified: ["in_progress", "rejected"],
  in_progress: ["completed", "rejected"],
  completed: [],
  rejected: [],
}

export function canMove(from: PrivacyStatus, to: PrivacyStatus): boolean {
  return MOVES[from].includes(to)
}

export function requireMove(from: PrivacyStatus, to: PrivacyStatus): void {
  if (!canMove(from, to))
    throw new PrivacyRequestError(
      TERMINAL_STATUSES.includes(from)
        ? "request_closed"
        : "invalid_transition",
      409,
      `a ${from} privacy request cannot become ${to}`
    )
}

export function requireResolution(
  kind: PrivacyKind,
  resolution: unknown
): Resolution {
  const r = requireOneOf(resolution, RESOLUTIONS, "resolution")
  if (!RESOLUTIONS_BY_KIND[kind].includes(r))
    throw bad("resolution", `does not close a ${kind} request`)
  return r
}
