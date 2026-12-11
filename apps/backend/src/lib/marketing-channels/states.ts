import { MedusaError } from "@medusajs/framework/utils"
import type { ChannelErrorOutcome } from "./errors"
import type { CampaignSnapshot, ProviderCampaignStatus } from "./types"

/**
 * Campaign state machine (commerce-operations.md section 8.1, frozen v1).
 *
 * `draft → awaiting_review → awaiting_approval → approved → scheduled →
 * submission_pending → (active | failed | reconciliation_required)`,
 * `active ↔ paused`, `active → completed`, non-terminal → `cancelled`.
 *
 * Interpretations (reported to the lead):
 * - `submission_pending` and `reconciliation_required` cannot be cancelled: the
 *   provider may already run the campaign, so the provider state must be known
 *   first. They leave only through the submission result or reconciliation.
 * - `reconciliation_required` leaves only to `active` (found at the provider)
 *   or `failed` (the provider guarantees it has no campaign under the key).
 * - `paused → cancelled` is allowed; `paused → completed` is not (8.1 names
 *   only `active → completed`).
 */
export const CAMPAIGN_STATES = [
  "draft",
  "awaiting_review",
  "awaiting_approval",
  "approved",
  "scheduled",
  "submission_pending",
  "active",
  "paused",
  "completed",
  "failed",
  "reconciliation_required",
  "cancelled",
] as const
export type CampaignState = (typeof CAMPAIGN_STATES)[number]

export const CAMPAIGN_TRANSITIONS: Readonly<Record<CampaignState, readonly CampaignState[]>> = {
  draft: ["awaiting_review", "cancelled"],
  awaiting_review: ["awaiting_approval", "cancelled"],
  awaiting_approval: ["approved", "cancelled"],
  approved: ["scheduled", "cancelled"],
  scheduled: ["submission_pending", "cancelled"],
  submission_pending: ["active", "failed", "reconciliation_required"],
  reconciliation_required: ["active", "failed"],
  active: ["paused", "completed", "cancelled"],
  paused: ["active", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
}

export const TERMINAL_CAMPAIGN_STATES: readonly CampaignState[] = CAMPAIGN_STATES.filter(
  (s) => CAMPAIGN_TRANSITIONS[s].length === 0
)

export class CampaignTransitionError extends Error {
  readonly code = "invalid_transition"
  constructor(readonly from: CampaignState, readonly to: CampaignState) {
    super(`invalid_transition: ${from} -> ${to}`)
    this.name = "CampaignTransitionError"
  }
}

export function canTransition(from: CampaignState, to: CampaignState): boolean {
  return CAMPAIGN_TRANSITIONS[from].includes(to)
}

export function assertTransition(from: CampaignState, to: CampaignState): void {
  if (!canTransition(from, to)) {
    throw new CampaignTransitionError(from, to)
  }
}

export function isTerminal(state: CampaignState): boolean {
  return CAMPAIGN_TRANSITIONS[state].length === 0
}

// ---------------------------------------------------------------------------
// Idempotency and the duplicate-creation guard.

/**
 * The provider idempotency key of a campaign. It is stable for every
 * submission attempt of the same campaign version, so a retry can never
 * create a second campaign at the provider.
 */
export function campaignIdempotencyKey(campaign_id: string, version = 1): string {
  if (!campaign_id || !Number.isSafeInteger(version) || version < 1) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_campaign_key")
  }
  return `camp:${campaign_id}:v${version}`
}

/**
 * The governance key of one submission attempt (mirrors section 4.4 v1.1):
 * each attempt needs its own decision and reservation, while the provider
 * key stays the same.
 */
export function governanceKeyForAttempt(campaignKey: string, attempt: number): string {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_attempt")
  }
  return `${campaignKey}:attempt:${attempt}`
}

export const MAX_SUBMISSION_ATTEMPTS = 3

export type SubmissionAttempt = {
  attempt: number
  idempotency_key: string
  result: "in_flight" | "accepted" | "rejected" | "not_sent" | "uncertain"
}

export type SubmissionPlan =
  | { action: "send"; attempt: number; idempotency_key: string; governance_key: string }
  | { action: "already_accepted" }
  | { action: "wait_in_flight" }
  | { action: "reconcile" }
  | { action: "stop"; reason: "rejected" | "max_attempts" | "key_changed" }

/**
 * Decides whether a campaign may be sent to the provider. A campaign whose
 * earlier attempt may have reached the provider is never sent again; it is
 * reconciled first.
 */
export function planSubmission(
  campaignKey: string,
  attempts: readonly SubmissionAttempt[],
  maxAttempts = MAX_SUBMISSION_ATTEMPTS
): SubmissionPlan {
  if (attempts.some((a) => a.idempotency_key !== campaignKey)) {
    return { action: "stop", reason: "key_changed" }
  }
  if (attempts.some((a) => a.result === "accepted")) {
    return { action: "already_accepted" }
  }
  if (attempts.some((a) => a.result === "uncertain")) {
    return { action: "reconcile" }
  }
  if (attempts.some((a) => a.result === "in_flight")) {
    return { action: "wait_in_flight" }
  }
  if (attempts.some((a) => a.result === "rejected")) {
    return { action: "stop", reason: "rejected" }
  }
  const notSent = attempts.filter((a) => a.result === "not_sent").length
  if (notSent >= maxAttempts) {
    return { action: "stop", reason: "max_attempts" }
  }
  const attempt = notSent + 1
  return {
    action: "send",
    attempt,
    idempotency_key: campaignKey,
    governance_key: governanceKeyForAttempt(campaignKey, attempt),
  }
}

// ---------------------------------------------------------------------------
// Outcomes.

export type SubmissionResult =
  | { ok: true }
  | { ok: false; outcome: ChannelErrorOutcome; retryable: boolean }

/**
 * The state after a submission from `submission_pending`.
 * `maybe_sent` and `invalid_response` always lead to `reconciliation_required`.
 * `definitely_not_sent` stays in `submission_pending` while a bounded retry is
 * left, else `failed`.
 */
export function stateAfterSubmission(
  result: SubmissionResult,
  attemptsUsed: number,
  maxAttempts = MAX_SUBMISSION_ATTEMPTS
): CampaignState {
  if (result.ok) {
    return "active"
  }
  switch (result.outcome) {
    case "maybe_sent":
    case "invalid_response":
      return "reconciliation_required"
    case "rejected":
      return "failed"
    case "definitely_not_sent":
      return result.retryable && attemptsUsed < maxAttempts ? "submission_pending" : "failed"
  }
}

export type ReconciliationResult =
  | { state: "active"; external_campaign_ref: string }
  | { state: "failed"; reason: "not_received" }
  | { state: "reconciliation_required"; reason: "lookup_failed" | "lookup_unsupported" }

/**
 * Reconciliation of an uncertain submission by idempotency key.
 * `lookup` is the provider snapshot, `null` when the provider has no campaign
 * under the key, or `"lookup_failed"` when the lookup itself failed.
 * `null` counts as definitely absent only when the adapter guarantees lookup
 * by key; otherwise the campaign stays for a human.
 */
export function reconcile(
  lookup: CampaignSnapshot | null | "lookup_failed",
  keyLookupGuaranteed: boolean
): ReconciliationResult {
  if (lookup === "lookup_failed") {
    return { state: "reconciliation_required", reason: "lookup_failed" }
  }
  if (lookup) {
    return { state: "active", external_campaign_ref: lookup.external_campaign_ref }
  }
  if (!keyLookupGuaranteed) {
    return { state: "reconciliation_required", reason: "lookup_unsupported" }
  }
  return { state: "failed", reason: "not_received" }
}

export type DriftCode =
  | "provider_paused"
  | "provider_running_while_paused"
  | "provider_ended"
  | "provider_rejected_by_policy"
  | "provider_running_while_closed"

export type DriftFinding = {
  code: DriftCode
  severity: "warning" | "critical"
  /** A transition the caller may record, when the machine allows one. */
  suggested_state: CampaignState | null
}

/**
 * Compares our state with the provider's. Spending at the provider while we
 * consider the campaign paused or closed is critical: it is unauthorised spend.
 */
export function detectDrift(
  local: CampaignState,
  provider: ProviderCampaignStatus
): DriftFinding | null {
  const closed = local === "completed" || local === "cancelled" || local === "failed"
  if (provider === "active") {
    if (local === "paused") {
      return { code: "provider_running_while_paused", severity: "critical", suggested_state: null }
    }
    if (closed) {
      return { code: "provider_running_while_closed", severity: "critical", suggested_state: null }
    }
    return null
  }
  if (local !== "active") {
    return null
  }
  if (provider === "paused") {
    return { code: "provider_paused", severity: "warning", suggested_state: "paused" }
  }
  if (provider === "ended") {
    return { code: "provider_ended", severity: "warning", suggested_state: "completed" }
  }
  return { code: "provider_rejected_by_policy", severity: "critical", suggested_state: "paused" }
}
