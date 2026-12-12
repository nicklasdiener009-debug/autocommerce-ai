/**
 * Customer service types (commerce-operations.md sections 5.1-5.4, frozen v1).
 * Pure values only; storage lives in src/modules/support.
 */

export const SUPPORT_LANGUAGES = ["nl", "de", "en"] as const
export type SupportLanguage = (typeof SUPPORT_LANGUAGES)[number]

export const SUPPORT_CHANNELS = [
  "email",
  "contact_form",
  "chat",
  "other",
] as const
export type SupportChannel = (typeof SUPPORT_CHANNELS)[number]

export const SUPPORT_CATEGORIES = [
  "order_status",
  "shipping",
  "delivery_delay",
  "product_info",
  "availability",
  "cancellation",
  "return",
  "refund",
  "damaged",
  "wrong_item",
  "payment",
  "complaint",
  "privacy_request",
  "fraud_concern",
  "other",
] as const
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number]

export const SUPPORT_PRIORITIES = ["low", "normal", "high", "urgent"] as const
export type SupportPriority = (typeof SUPPORT_PRIORITIES)[number]

export const CASE_STATUSES = [
  "new",
  "open",
  "waiting_customer",
  "waiting_internal",
  "escalated",
  "resolved",
  "closed",
] as const
export type CaseStatus = (typeof CASE_STATUSES)[number]

export const IDENTITY_STATES = [
  "none",
  "verified_order_token",
  "failed",
] as const
export type IdentityState = (typeof IDENTITY_STATES)[number]

export const MESSAGE_DIRECTIONS = [
  "inbound",
  "outbound_draft",
  "outbound_approved",
  "internal_note",
] as const
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number]

export const KNOWLEDGE_STATUSES = ["draft", "approved", "retired"] as const
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number]

/** Signals the classifier can raise next to the category (section 5.4). */
export const SUPPORT_SIGNALS = [
  "complaint",
  "safety",
  "fraud",
  "legal_threat",
  "chargeback",
  "privacy",
  "refund_request",
  "urgent_wording",
  "instruction_like_text",
  "obfuscated_text",
  /**
   * The text itself says identity is in doubt: verification keeps failing,
   * someone writes for another person, or asks to act from a different
   * address or account (AG-010-04). Escalates as identity_uncertain.
   */
  "identity_doubt",
  /**
   * The text touches identity (account, login, code, writing for someone
   * else). Escalates only together with a failed verification on the case.
   */
  "identity_mention",
  /**
   * An informational question (a how-to about the store, or a tie only
   * between informational categories) with no trouble marker; lets the bot
   * answer under the inverted default (round 5).
   */
  "informational_question",
  /**
   * (AG-010-37) The sender asks only to change their own delivery address
   * or account e-mail, nothing else in the mail. Escalates as
   * identity_uncertain unless the sender is verified for the order (order
   * token, and the sender e-mail does not mismatch); then the bot may answer.
   */
  "self_service_change",
] as const
export type SupportSignal = (typeof SUPPORT_SIGNALS)[number]

/** Escalation reasons (section 5.4); the list is closed. */
export const ESCALATION_REASONS = [
  "identity_uncertain",
  "complaint",
  "safety",
  "fraud",
  "legal_threat",
  "chargeback",
  "privacy_request",
  "refund_above_limit",
  "conflicting_knowledge",
  "repeated_failure",
  /**
   * Inverted default (AG-010-04 round 5, needs the 5.4 amendment): the case
   * is not one the bot may handle alone (category outside the allow-list,
   * unclear category, or text that addresses the system) and no other
   * reason applies.
   */
  "outside_auto_scope",
] as const
export type EscalationReason = (typeof ESCALATION_REASONS)[number]

/** Why an admin escalated by hand: a fixed list, never free text. */
export const MANUAL_ESCALATION_REASONS = [
  ...ESCALATION_REASONS,
  "manual_review",
] as const
export type ManualEscalationReason = (typeof MANUAL_ESCALATION_REASONS)[number]

/** Why an admin rejected a draft: a fixed list, never free text. */
export const DRAFT_REJECT_REASONS = [
  "inaccurate",
  "incomplete",
  "wrong_tone",
  "wrong_language",
  "policy_conflict",
  "other",
] as const
export type DraftRejectReason = (typeof DRAFT_REJECT_REASONS)[number]

export type Classification = {
  category: SupportCategory
  urgency: SupportPriority
  signals: SupportSignal[]
  confidence: "high" | "low"
}

/** A knowledge item as the pure draft code sees it (section 5.3). */
export type KnowledgeView = {
  id: string
  key: string
  store_id: string | null
  market: string | null
  language: SupportLanguage
  version: number
  status: KnowledgeStatus
  body: string
  effective_from: Date
  review_by: Date | null
}
