import { LifecycleError, gateNotMet } from "./errors"

/**
 * Lifecycle states and transition rules (product-lifecycle.md sections 2 and
 * 5.1). Pure: the service applies them to the stored current state.
 */
export const LIFECYCLE_STATES = {
  supplier_record: 1,
  normalised_product: 2,
  research_candidate: 3,
  evaluated_opportunity: 4,
  validated_product: 5,
  approved_launch_candidate: 6,
  published_product: 7,
  measured_product: 8,
} as const

export type LifecycleState =
  (typeof LIFECYCLE_STATES)[keyof typeof LIFECYCLE_STATES]

export const MIN_STATE = 1
export const MAX_STATE = 8

export const isLifecycleState = (v: unknown): v is LifecycleState =>
  typeof v === "number" &&
  Number.isInteger(v) &&
  v >= MIN_STATE &&
  v <= MAX_STATE

export const ACTOR_TYPES = ["system", "admin", "agent"] as const
export type ActorType = (typeof ACTOR_TYPES)[number]
export type Actor = { actor_type: ActorType; actor_id: string }

export const APPROVAL_SUBJECTS = [
  "launch",
  "publication",
  "price",
  "campaign",
  "policy",
] as const
export type ApprovalSubject = (typeof APPROVAL_SUBJECTS)[number]

export const APPROVAL_DECISIONS = [
  "pending",
  "approved",
  "rejected",
  "expired",
] as const
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]

/**
 * Checks one transition against the record's current state (`null` = no
 * event yet). `from` must be the current state; a forward move goes exactly
 * one state up (the first event is null -> 1); a back move may go to any
 * lower state. Throws `LifecycleError`; returns nothing when allowed.
 */
export function checkTransition(
  current: LifecycleState | null,
  from: LifecycleState | null,
  to: LifecycleState
): void {
  if (from !== null && !isLifecycleState(from))
    throw new LifecycleError(
      "invalid_transition",
      400,
      "from is not a lifecycle state"
    )
  if (!isLifecycleState(to))
    throw new LifecycleError(
      "invalid_transition",
      400,
      "to is not a lifecycle state"
    )
  if (from === to)
    throw new LifecycleError(
      "invalid_transition",
      400,
      "from and to are the same state"
    )
  if (from !== current)
    throw gateNotMet(
      `from ${from ?? "none"} is not the current state ${current ?? "none"}`
    )
  const expectedNext = (from ?? 0) + 1
  if (to > (from ?? 0) && to !== expectedNext)
    throw gateNotMet(`state ${to} skips state ${expectedNext}`)
}

export type ApprovalBinding = {
  subject_type: ApprovalSubject
  subject_id: string
  store_id: string | null
}

export type ApprovalRow = ApprovalBinding & {
  decision: ApprovalDecision
  expires_at: Date | string
  evidence_snapshot_hash: string
  consumed_at?: Date | string | null
}

export const MAX_APPROVAL_DURATION_MS = 30 * 24 * 60 * 60 * 1000

export function approvalExpiryAllowed(
  expiresAt: Date,
  requestedAt: Date
): boolean {
  const expires = expiresAt.getTime()
  const requested = requestedAt.getTime()
  return (
    Number.isFinite(expires) &&
    Number.isFinite(requested) &&
    expires > requested &&
    expires - requested <= MAX_APPROVAL_DURATION_MS
  )
}

export const APPROVAL_NOTE_CODES = [
  "evidence_reviewed",
  "requires_follow_up",
  "insufficient_evidence",
  // B183-08: set only by confirmOwnApproval; the decision route refuses it.
  "owner_confirmed",
] as const

/** Note stored on an owner's own approval confirmed with phrase + delay. */
export const OWNER_CONFIRMED_NOTE = "owner_confirmed"

export type ApprovalNoteCode = (typeof APPROVAL_NOTE_CODES)[number]

export function isApprovalNoteCode(value: unknown): value is ApprovalNoteCode {
  return (
    typeof value === "string" &&
    (APPROVAL_NOTE_CODES as readonly string[]).includes(value)
  )
}

const time = (d: Date | string) => new Date(d).getTime()

/**
 * The decision as read at `now`: a pending or approved row past `expires_at`
 * reads as `expired`. Rows are never edited for expiry (section 5.1).
 */
export function effectiveDecision(
  row: ApprovalRow,
  now: Date
): ApprovalDecision {
  if (
    (row.decision === "pending" || row.decision === "approved") &&
    now.getTime() >= time(row.expires_at)
  )
    return "expired"
  return row.decision
}

/** An approval counts only if approved, unexpired and for the current evidence. */
export function approvalValid(
  row: ApprovalRow | null | undefined,
  binding: ApprovalBinding,
  currentHash: string,
  now: Date
): boolean {
  return (
    !!row &&
    row.subject_type === binding.subject_type &&
    row.subject_id === binding.subject_id &&
    (row.store_id ?? null) === binding.store_id &&
    row.consumed_at == null &&
    effectiveDecision(row, now) === "approved" &&
    typeof currentHash === "string" &&
    currentHash.length > 0 &&
    row.evidence_snapshot_hash === currentHash
  )
}
