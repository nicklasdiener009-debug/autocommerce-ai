import { MedusaError } from "@medusajs/framework/utils"
import type { ChannelErrorCode, ChannelErrorOutcome } from "./errors"
import type { ExceptionKind } from "../ops/exception-port"
import type {
  Budget,
  CampaignSnapshot,
  ProviderCampaignStatus,
  SpendReport,
} from "./types"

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
 * - `submission_pending → scheduled`: governance answered deny or
 *   require_approval before anything was sent. The campaign waits for a new
 *   attempt, which gets a new governance key (review M1).
 * - When reconciliation cannot decide (`lookup_failed`, `lookup_unsupported`),
 *   an admin user records `active` or `failed` with evidence through
 *   `adminResolveReconciliation` (review M2).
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

export const CAMPAIGN_TRANSITIONS: Readonly<
  Record<CampaignState, readonly CampaignState[]>
> = {
  draft: ["awaiting_review", "cancelled"],
  awaiting_review: ["awaiting_approval", "cancelled"],
  awaiting_approval: ["approved", "cancelled"],
  approved: ["scheduled", "cancelled"],
  scheduled: ["submission_pending", "cancelled"],
  submission_pending: [
    "active",
    "failed",
    "reconciliation_required",
    "scheduled",
  ],
  reconciliation_required: ["active", "failed"],
  active: ["paused", "completed", "cancelled"],
  paused: ["active", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
}

export const TERMINAL_CAMPAIGN_STATES: readonly CampaignState[] =
  CAMPAIGN_STATES.filter((s) => CAMPAIGN_TRANSITIONS[s].length === 0)

export class CampaignTransitionError extends Error {
  readonly code = "invalid_transition"
  constructor(
    readonly from: CampaignState,
    readonly to: CampaignState
  ) {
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
export function campaignIdempotencyKey(
  campaign_id: string,
  version = 1
): string {
  if (!campaign_id || !Number.isSafeInteger(version) || version < 1) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "invalid_campaign_key"
    )
  }
  return `camp:${campaign_id}:v${version}`
}

/**
 * The governance key of one submission attempt (mirrors section 4.4 v1.1):
 * each attempt needs its own decision and reservation, while the provider
 * key stays the same.
 */
export function governanceKeyForAttempt(
  campaignKey: string,
  attempt: number
): string {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_attempt")
  }
  return `${campaignKey}:attempt:${attempt}`
}

export const MAX_SUBMISSION_ATTEMPTS = 3
/**
 * Governance blocks do not use up a send retry, but they are capped too, so a
 * campaign cannot loop between `scheduled` and `submission_pending` forever.
 * At the cap the campaign is `failed` and an exception of kind
 * `governance_denied` is opened.
 */
export const MAX_GOVERNANCE_BLOCKS = 10
export const GOVERNANCE_BLOCK_EXCEPTION_KIND: ExceptionKind =
  "governance_denied"

export type SubmissionAttempt = {
  attempt: number
  idempotency_key: string
  /**
   * `blocked_by_governance`: governance denied or required approval before
   * sending. It does not count against the retry limit, but the next attempt
   * still gets a new number and governance key.
   */
  result:
    | "in_flight"
    | "accepted"
    | "rejected"
    | "not_sent"
    | "uncertain"
    | "blocked_by_governance"
}

export type SubmissionPlan =
  | {
      action: "send"
      attempt: number
      idempotency_key: string
      governance_key: string
    }
  | { action: "already_accepted" }
  | { action: "wait_in_flight" }
  | { action: "reconcile" }
  | {
      action: "stop"
      reason: "rejected" | "max_attempts" | "governance_blocked" | "key_changed"
    }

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
  const blocked = attempts.filter(
    (a) => a.result === "blocked_by_governance"
  ).length
  if (blocked >= MAX_GOVERNANCE_BLOCKS) {
    return { action: "stop", reason: "governance_blocked" }
  }
  const attempt = attempts.length + 1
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
  | {
      ok: false
      code: ChannelErrorCode
      outcome: ChannelErrorOutcome
      retryable: boolean
    }

/** Governance answers that leave the campaign retryable after a new decision. */
export const GOVERNANCE_BLOCK_CODES: readonly ChannelErrorCode[] = [
  "governance_denied",
  "approval_required",
  "authorization_mismatch",
]

/**
 * The state after a submission from `submission_pending`.
 * - `maybe_sent` and `invalid_response` always lead to `reconciliation_required`.
 * - A governance block (deny, require_approval, an allow for another call) goes
 *   back to `scheduled`: nothing was sent, and the next attempt needs a new
 *   governance key and decision. It does not use up a retry.
 * - Other `definitely_not_sent` errors stay in `submission_pending` while a
 *   bounded retry is left and the error is retryable, else `failed`.
 *   The `MAX_GOVERNANCE_BLOCKS`th block is `failed` (open an exception of kind
 *   `GOVERNANCE_BLOCK_EXCEPTION_KIND`).
 * - `rejected` is `failed`.
 * `counts` hold the attempts so far including this one.
 */
export function stateAfterSubmission(
  result: SubmissionResult,
  counts: { not_sent: number; governance_blocks?: number },
  maxAttempts = MAX_SUBMISSION_ATTEMPTS
): CampaignState {
  const notSentAttempts = counts.not_sent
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
      if (GOVERNANCE_BLOCK_CODES.includes(result.code)) {
        return (counts.governance_blocks ?? 0) >= MAX_GOVERNANCE_BLOCKS
          ? "failed"
          : "scheduled"
      }
      return result.retryable && notSentAttempts < maxAttempts
        ? "submission_pending"
        : "failed"
  }
}

/** How a submission result is recorded in the attempt history for `planSubmission`. */
export function attemptResultFor(
  result: SubmissionResult
): SubmissionAttempt["result"] {
  if (result.ok) {
    return "accepted"
  }
  switch (result.outcome) {
    case "maybe_sent":
    case "invalid_response":
      return "uncertain"
    case "rejected":
      return "rejected"
    case "definitely_not_sent":
      return GOVERNANCE_BLOCK_CODES.includes(result.code)
        ? "blocked_by_governance"
        : "not_sent"
  }
}

export type ReconciliationResult =
  | { state: "active"; external_campaign_ref: string }
  | { state: "failed"; reason: "not_received" }
  | {
      state: "reconciliation_required"
      reason: "lookup_failed" | "lookup_unsupported"
    }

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
    return {
      state: "active",
      external_campaign_ref: lookup.external_campaign_ref,
    }
  }
  if (!keyLookupGuaranteed) {
    return { state: "reconciliation_required", reason: "lookup_unsupported" }
  }
  return { state: "failed", reason: "not_received" }
}

export type AdminReconciliation = {
  /** The campaign's current state; must be `reconciliation_required`. */
  current_state: CampaignState
  /** The last automatic reconciliation; must have been undecided. */
  last_reconcile: ReconciliationResult
  actor: { type: "admin" | "system" | "agent"; id: string }
  state: "active" | "failed"
  /** Reference to the evidence the admin checked (provider console export, ticket). */
  evidence_ref: string
  external_campaign_ref?: string
}

export type AdminReconciliationResult =
  | {
      ok: true
      state: "active" | "failed"
      evidence_ref: string
      decided_by: string
      external_campaign_ref: string | null
    }
  | {
      ok: false
      code: "admin_required" | "evidence_required" | "external_ref_required"
    }

export class ReconciliationPreconditionError extends Error {
  readonly code = "reconciliation_not_undecided"
  constructor(
    readonly current_state: CampaignState,
    readonly last_state: ReconciliationResult["state"]
  ) {
    super(
      `reconciliation_not_undecided: state ${current_state}, last reconcile ${last_state}`
    )
    this.name = "ReconciliationPreconditionError"
  }
}

/**
 * The human exit from `reconciliation_required` when automatic reconciliation
 * could not decide: only an admin user, only with evidence, and `active` only
 * with the provider's campaign ref. Throws `ReconciliationPreconditionError`
 * unless the campaign is in `reconciliation_required` and the last automatic
 * reconciliation ended with `lookup_failed` or `lookup_unsupported`.
 */
export function adminResolveReconciliation(
  input: AdminReconciliation
): AdminReconciliationResult {
  if (
    input.current_state !== "reconciliation_required" ||
    input.last_reconcile.state !== "reconciliation_required"
  ) {
    throw new ReconciliationPreconditionError(
      input.current_state,
      input.last_reconcile.state
    )
  }
  if (input.actor.type !== "admin" || !input.actor.id) {
    return { ok: false, code: "admin_required" }
  }
  if (!input.evidence_ref.trim()) {
    return { ok: false, code: "evidence_required" }
  }
  if (input.state === "active" && !input.external_campaign_ref?.trim()) {
    return { ok: false, code: "external_ref_required" }
  }
  return {
    ok: true,
    state: input.state,
    evidence_ref: input.evidence_ref.trim(),
    decided_by: input.actor.id,
    external_campaign_ref: input.external_campaign_ref?.trim() || null,
  }
}

const PRE_ACTIVATION: readonly CampaignState[] = [
  "draft",
  "awaiting_review",
  "awaiting_approval",
  "approved",
  "scheduled",
]

export type DriftCode =
  | "provider_paused"
  | "provider_running_while_paused"
  | "provider_ended"
  | "provider_rejected_by_policy"
  | "provider_running_while_closed"
  | "provider_running_before_activation"
  | "budget_mismatch"
  | "spend_over_budget"

export type DriftFinding = {
  code: DriftCode
  severity: "warning" | "critical"
  /** A transition the caller may record, when the machine allows one. */
  suggested_state: CampaignState | null
  /** Exception kind the caller opens for this finding, when one applies. */
  exception_kind?: ExceptionKind
}

/**
 * Compares our state with the provider's.
 * `submission_pending` is deliberately not flagged when the provider reports
 * `active`: a create that succeeded but whose answer is still being processed
 * looks exactly like that, and `stateAfterSubmission` / `reconcile` settle it.
 * Spending at the provider while we
 * consider the campaign paused or closed is critical: it is unauthorised spend.
 */
export function detectDrift(
  local: CampaignState,
  provider: ProviderCampaignStatus
): DriftFinding | null {
  const closed =
    local === "completed" || local === "cancelled" || local === "failed"
  if (provider === "active") {
    if (local === "paused") {
      return {
        code: "provider_running_while_paused",
        severity: "critical",
        suggested_state: null,
      }
    }
    if (closed) {
      return {
        code: "provider_running_while_closed",
        severity: "critical",
        suggested_state: null,
      }
    }
    if (PRE_ACTIVATION.includes(local)) {
      return {
        code: "provider_running_before_activation",
        severity: "critical",
        suggested_state: null,
      }
    }
    return null
  }
  if (local !== "active") {
    return null
  }
  if (provider === "paused") {
    return {
      code: "provider_paused",
      severity: "warning",
      suggested_state: "paused",
    }
  }
  if (provider === "ended") {
    return {
      code: "provider_ended",
      severity: "warning",
      suggested_state: "completed",
    }
  }
  return {
    code: "provider_rejected_by_policy",
    severity: "critical",
    suggested_state: "paused",
  }
}

/**
 * Budget and spend drift: the provider's budget must equal the governed
 * (authorised) budget, and no reported day may spend more than it. Either is
 * critical, because it is spend nobody authorised; the caller pauses the
 * campaign and opens an exception of kind `budget_overrun`.
 */
export function detectBudgetDrift(
  governed: Budget,
  snapshot: Pick<CampaignSnapshot, "budget">,
  spend?: Pick<SpendReport, "days" | "currency">
): DriftFinding[] {
  const out: DriftFinding[] = []
  if (
    snapshot.budget.daily_minor !== governed.daily_minor ||
    snapshot.budget.currency !== governed.currency
  ) {
    out.push({
      code: "budget_mismatch",
      severity: "critical",
      suggested_state: "paused",
      exception_kind: "budget_overrun",
    })
  }
  if (
    spend &&
    (spend.currency !== governed.currency ||
      spend.days.some(
        (d) =>
          d.currency !== governed.currency ||
          d.amount_minor > governed.daily_minor
      ))
  ) {
    out.push({
      code: "spend_over_budget",
      severity: "critical",
      suggested_state: "paused",
      exception_kind: "budget_overrun",
    })
  }
  return out
}
