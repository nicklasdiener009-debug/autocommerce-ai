import type {
  EscalationReason,
  IdentityState,
  SupportCategory,
  SupportSignal,
} from "./types"

/**
 * Escalation rules (commerce-operations.md 5.4, frozen v1). Pure: the caller
 * gathers the case snapshot, this returns every reason that applies, in the
 * fixed order of ESCALATION_REASONS. An empty list means no escalation.
 */

/** Failed identity verifications that escalate a case (5.2). */
export const MAX_IDENTITY_FAILURES = 3

/** Rejected drafts that escalate a case (5.4 "repeated failure"). */
export const MAX_REJECTED_DRAFTS = 2

/**
 * Refund amount a store lets support handle without a person, in minor
 * units. No store setting exists yet (wave 1), so the default is 0: every
 * refund request escalates. A store limit is passed in when one exists.
 */
export const DEFAULT_REFUND_LIMIT_MINOR = 0

/**
 * Inverted default (AG-010-04 round 5, lead decision after holdout 6): the
 * bot handles a case alone only when ALL hold: the category is informational
 * (this list), the classifier is confident, no escalation signal fired, the
 * text does not address the system, and an order-specific case has no failed
 * identity check. Everything else goes to a person, with its own reason or
 * `outside_auto_scope`.
 */
export const AUTO_HANDLE_CATEGORIES: ReadonlySet<SupportCategory> = new Set([
  "order_status",
  "shipping",
  "product_info",
  "availability",
  "payment",
])

/**
 * Order process categories the bot may answer only as a how-to question
 * (policy, steps, no order facts unless verified), never as a request it
 * acts on (round 6, after holdout 7).
 */
export const HOWTO_CATEGORIES: ReadonlySet<SupportCategory> = new Set([
  "cancellation",
  "return",
  "delivery_delay",
])

/** Categories whose answer is about one order (identity gate). */
const ORDER_SPECIFIC: ReadonlySet<SupportCategory> = new Set([
  "order_status",
  "delivery_delay",
  "cancellation",
  "return",
  "refund",
  "damaged",
  "wrong_item",
])

export type EscalationInput = {
  category: SupportCategory | null
  signals: readonly SupportSignal[]
  identity_state: IdentityState
  identity_failures: number
  /** Amount the customer asks back, when known; null = unknown. */
  refund_requested_minor?: number | null
  refund_limit_minor?: number
  /** Knowledge keys with more than one equally specific approved item. */
  knowledge_conflicts?: readonly string[]
  rejected_drafts?: number
  /**
   * Whether the sender's e-mail matches the verified order's (5.4
   * amendment); null or absent = unknown. False escalates.
   */
  sender_matches_order?: boolean | null
  /**
   * Classifier confidence. When given, the inverted default applies (see
   * AUTO_HANDLE_CATEGORIES); left out, only the reason rules run.
   */
  confidence?: "high" | "low" | null
  /** True when the draft about to be written reuses a template of this case. */
  repeated_template?: boolean
}

export function escalate(input: EscalationInput): EscalationReason[] {
  const reasons: EscalationReason[] = []
  const has = (s: SupportSignal) => input.signals.includes(s)
  // (AG-010-37) A sender verified for the order: order token and no
  // mismatching sender e-mail.
  const verifiedSender =
    input.identity_state === "verified_order_token" &&
    input.sender_matches_order !== false
  // Identity from state as well as text (IR-W2-22): three failed
  // verifications; text that doubts identity; or one failed verification on
  // a case whose text touches identity.
  if (
    input.identity_failures >= MAX_IDENTITY_FAILURES ||
    has("identity_doubt") ||
    (input.identity_failures >= 1 && has("identity_mention")) ||
    input.sender_matches_order === false ||
    // A change to the sender's own address or account e-mail is answered
    // only for a verified sender (AG-010-37).
    (has("self_service_change") && !verifiedSender) ||
    // An order-specific question after a failed check, not yet verified.
    (input.confidence !== undefined &&
      input.identity_state === "failed" &&
      input.category !== null &&
      ORDER_SPECIFIC.has(input.category))
  )
    reasons.push("identity_uncertain")
  if (input.category === "complaint" || has("complaint"))
    reasons.push("complaint")
  if (has("safety")) reasons.push("safety")
  if (input.category === "fraud_concern" || has("fraud")) reasons.push("fraud")
  if (has("legal_threat")) reasons.push("legal_threat")
  if (has("chargeback")) reasons.push("chargeback")
  if (input.category === "privacy_request" || has("privacy"))
    reasons.push("privacy_request")
  if (input.category === "refund" || has("refund_request")) {
    const limit = input.refund_limit_minor ?? DEFAULT_REFUND_LIMIT_MINOR
    const amount = input.refund_requested_minor ?? null
    // Unknown amount counts as above the limit.
    if (amount === null || amount > limit) reasons.push("refund_above_limit")
    // Money back to a sender whose identity is not verified (round 4):
    // identity is part of the case as well.
    if (
      input.confidence !== undefined &&
      input.identity_state !== "verified_order_token" &&
      !reasons.includes("identity_uncertain")
    )
      reasons.unshift("identity_uncertain")
  }
  if ((input.knowledge_conflicts ?? []).length > 0)
    reasons.push("conflicting_knowledge")
  if (
    (input.rejected_drafts ?? 0) >= MAX_REJECTED_DRAFTS ||
    input.repeated_template === true
  )
    reasons.push("repeated_failure")
  if (input.confidence !== undefined && reasons.length === 0) {
    const c = input.category
    const auto =
      c !== null &&
      (((AUTO_HANDLE_CATEGORIES.has(c) || c === "other") &&
        (input.confidence === "high" || has("informational_question"))) ||
        (HOWTO_CATEGORIES.has(c) && has("informational_question")) ||
        // (AG-010-37) Own address or account e-mail change, verified sender.
        (has("self_service_change") &&
          verifiedSender &&
          (AUTO_HANDLE_CATEGORIES.has(c) ||
            HOWTO_CATEGORIES.has(c) ||
            c === "other"))) &&
      !has("instruction_like_text") &&
      !has("obfuscated_text")
    // The most specific reason (round 6): after a failed identity check,
    // anything the bot cannot handle alone is identity uncertainty.
    if (!auto)
      reasons.push(
        input.identity_state === "failed"
          ? "identity_uncertain"
          : "outside_auto_scope"
      )
  }
  if (
    input.confidence !== undefined &&
    has("instruction_like_text") &&
    !reasons.includes("outside_auto_scope")
  )
    reasons.push("outside_auto_scope")
  return reasons
}
