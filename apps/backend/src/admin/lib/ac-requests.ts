import { seg, type AcRequest } from "./ac-api"

/**
 * Every read and every control of the control centre as a plain request
 * object. Pages send exactly these objects, and confirmation dialogs print
 * them, so what the owner confirms is what is sent. Each builder targets an
 * existing wave 1 route (contract 4.6, 4.7, 5, 6.3-6.5, 12); nothing here
 * adds a backend route.
 */

/** Support takes its store scope from this header (contract 12). */
export const STORE_HEADER = "x-ac-store-id"

/** Governance accepts "global" for store_id null (contract 12). */
export const GLOBAL_SCOPE = "global"

export const NOTE_CODES = [
  "investigated",
  "fixed_upstream",
  "corrected_in_ledger",
  "duplicate",
  "false_positive",
  "accepted_risk",
  "waiting_on_supplier",
  "waiting_on_customer",
  "needs_owner_decision",
] as const
export type NoteCode = (typeof NOTE_CODES)[number]

/** Source notes of a measurement entry (commerce-analytics `SOURCE_NOTE_CODES`). */
export const MEASUREMENT_NOTE_CODES = [
  "invoice",
  "stripe_dashboard",
  "carrier_invoice",
  "estimate",
  "correction",
] as const
export type MeasurementNoteCode = (typeof MEASUREMENT_NOTE_CODES)[number]

/** Order operations statuses (lib/order-ops/states.ts ORDER_OPS_STATUSES). */
export const ORDER_OPS_STATUS_FILTERS = [
  "received",
  "payment_pending",
  "payment_verified",
  "eligibility_pending",
  "ready_for_routing",
  "routed",
  "in_fulfilment",
  "partially_fulfilled",
  "fulfilled",
  "completed",
  "risk_review",
  "awaiting_approval",
  "blocked_by_policy",
  "cancellation_requested",
  "manual_intervention",
  "cancelled",
] as const

/** Privacy request statuses and decisions (modules/privacy-request/rules.ts). */
export const PRIVACY_STATUS_FILTERS = [
  "received",
  "verified",
  "in_progress",
  "completed",
  "rejected",
] as const
export const PRIVACY_REJECT_REASONS = [
  "identity_not_verified",
  "duplicate",
  "not_applicable",
  "withdrawn",
] as const
export type PrivacyRejectReason = (typeof PRIVACY_REJECT_REASONS)[number]

export const MEASUREMENT_MARKETS = ["nl", "de"] as const
export type MeasurementMarket = (typeof MEASUREMENT_MARKETS)[number]

export const EXCEPTION_STATUSES = [
  "open",
  "in_progress",
  "waiting_approval",
  "resolved",
  "dismissed",
] as const
export const EXCEPTION_SEVERITIES = [
  "low",
  "medium",
  "high",
  "critical",
] as const

export const APPROVAL_DECISIONS = [
  "approved",
  "rejected",
  "revision_requested",
] as const
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]
/** Reason codes the governance service accepts per decision (governance rules DECIDE_REASONS). */
export const DECIDE_REASONS = {
  approved: ["evidence_reviewed", "within_policy"],
  rejected: [
    "evidence_reviewed",
    "outside_policy",
    "insufficient_evidence",
    "risk_too_high",
  ],
  revision_requested: [
    "insufficient_evidence",
    "parameters_wrong",
    "requires_follow_up",
  ],
} as const satisfies Record<ApprovalDecision, readonly string[]>

/** Pause scopes the control centre offers (contract 6.5). */
export const PAUSE_SCOPES = [
  "global",
  "store",
  "action_category",
  "supplier_orders",
  "advertising",
  "price_changes",
  "publication",
  "customer_messages",
] as const
export type PauseScope = (typeof PAUSE_SCOPES)[number]
export const ACTION_CATEGORIES = ["read", "controlled", "restricted"] as const

export const RETURN_DECISIONS = ["authorise", "reject", "escalate"] as const
export type ReturnDecision = (typeof RETURN_DECISIONS)[number]
/** Reason codes offered per return decision (route accepts any code-shaped value). */
export const RETURN_DECISION_REASONS = {
  authorise: ["within_policy", "evidence_reviewed"],
  reject: ["outside_policy", "insufficient_evidence"],
  escalate: ["needs_owner_decision"],
} as const satisfies Record<ReturnDecision, readonly string[]>
export const RETURN_STATUS_FILTERS = [
  "requested",
  "under_review",
  "escalated",
  "authorised",
  "rejected",
] as const
export const CANCEL_DECISIONS = ["approve", "decline"] as const
export type CancelDecision = (typeof CANCEL_DECISIONS)[number]
export const CANCEL_DECISION_REASONS = {
  approve: ["customer_request"],
  decline: ["already_shipped", "outside_policy"],
} as const satisfies Record<CancelDecision, readonly string[]>

export const DRAFT_REJECT_REASONS = [
  "inaccurate",
  "incomplete",
  "wrong_tone",
  "wrong_language",
  "policy_conflict",
  "other",
] as const

export const SUPPLIER_ORDER_STATUSES = [
  "draft",
  "awaiting_approval",
  "submission_pending",
  "blocked_by_policy",
  "submission_uncertain",
  "accepted",
  "rejected",
  "processing",
  "partially_shipped",
  "shipped",
  "delivered",
  "cancellation_requested",
  "manual_intervention",
  "cancelled",
] as const

export const CASE_STATUSES = [
  "new",
  "open",
  "waiting_customer",
  "waiting_internal",
  "escalated",
  "resolved",
  "closed",
] as const

/** Escalation reasons of the hand-off queue (contract 5.4); mirrors lib/support/types. */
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
  "outside_auto_scope",
] as const

/** Classifier signals that mean the customer text tries to steer the system. */
export const INJECTION_SIGNALS = [
  "instruction_like_text",
  "obfuscated_text",
] as const

const CODE = /^[a-z][a-z0-9_]{0,63}$/

/** A reason code the governance routes accept (snake_case). */
export function isReasonCode(v: string): boolean {
  return CODE.test(v)
}

const page = (limit = 50, offset = 0) => ({ limit, offset })

// ----- reads ----------------------------------------------------------------

export const reads = {
  /** Store profiles (launch routes use these ids, not sales channel ids). */
  stores: (): AcRequest => ({ method: "GET", path: "/admin/ac/stores" }),
  launchRuns: (store_id: string): AcRequest => ({
    method: "GET",
    path: "/admin/ac/validation/runs",
    query: { store_id, ...page(100) },
  }),
  launchPackages: (store_id: string): AcRequest => ({
    method: "GET",
    path: "/admin/ac/launch/packages",
    query: { store_id, ...page(100) },
  }),
  launchEvents: (store_id: string): AcRequest => ({
    method: "GET",
    path: "/admin/ac/launch/events",
    query: { store_id, ...page(100) },
  }),
  /** Products research evaluated that are not live in the store; `offset` is a catalogue position. */
  launchCandidates: (store_id: string, offset = 0): AcRequest => ({
    method: "GET",
    path: "/admin/ac/launch/candidates",
    query: { store_id, limit: 20, offset },
  }),
  eligibility: (store_id: string, link_id: string): AcRequest => ({
    method: "GET",
    path: `/admin/ac/validation/links/${seg(link_id)}`,
    query: { store_id },
  }),
  packageApprovals: (
    subject_type: "launch" | "publication",
    subject_id: string,
    store_id: string
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/approvals",
    query: { subject_type, subject_id, store_id, ...page(20) },
  }),
  /** AG-015-41: the aggregate owner overview (one read, per store tiles). */
  overview: (): AcRequest => ({
    method: "GET",
    path: "/admin/ac/overview",
  }),
  alerts: (): AcRequest => ({
    method: "GET",
    path: "/admin/ac/alerts",
  }),
  pricingProposals: (
    store_id: string,
    f: { status?: string; limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/pricing/proposals",
    query: { store_id, status: f.status, ...page(f.limit, f.offset) },
  }),
  pricingHistory: (
    store_id: string,
    f: { limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/pricing/history",
    query: { store_id, ...page(f.limit, f.offset) },
  }),
  pricingAlerts: (
    store_id: string,
    f: { status?: string; limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/pricing/alerts",
    query: { store_id, status: f.status, ...page(f.limit, f.offset) },
  }),
  pricingCostProfiles: (store_id: string, limit = 20): AcRequest => ({
    method: "GET",
    path: "/admin/ac/pricing/cost-profiles",
    query: { store_id, limit },
  }),
  salesChannels: (): AcRequest => ({
    method: "GET",
    path: "/admin/sales-channels",
    query: { limit: 100, fields: "id,name" },
  }),
  exceptions: (
    store_id: string,
    f: {
      status?: string
      severity?: string
      kind?: string
      limit?: number
      offset?: number
    } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/exceptions",
    query: {
      store_id,
      status: f.status,
      severity: f.severity,
      kind: f.kind,
      ...page(f.limit, f.offset),
    },
  }),
  approvals: (
    store_id: string,
    f: { decision?: string; limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/governance/approvals",
    query: { store_id, decision: f.decision, ...page(f.limit, f.offset) },
  }),
  budgets: (
    store_id: string,
    f: { mode?: string; limit?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/governance/budgets",
    query: { store_id, mode: f.mode, ...page(f.limit ?? 100) },
  }),
  reservations: (
    store_id: string,
    f: { state?: string; overrun?: boolean; limit?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/governance/reservations",
    query: {
      store_id,
      state: f.state,
      overrun: f.overrun === undefined ? undefined : String(f.overrun),
      ...page(f.limit ?? 100),
    },
  }),
  audit: (
    store_id: string,
    f: {
      actor_id?: string
      actor_type?: string
      action?: string
      from?: string
      to?: string
      limit?: number
      offset?: number
    } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/governance/audit",
    query: {
      store_id,
      actor_id: f.actor_id,
      actor_type: f.actor_type,
      action: f.action,
      from: f.from,
      to: f.to,
      ...page(f.limit, f.offset),
    },
  }),
  pauses: (history = false): AcRequest => ({
    method: "GET",
    path: "/admin/ac/governance/pauses",
    query: {
      history: history ? "true" : undefined,
      limit: history ? 50 : undefined,
    },
  }),
  supplierOrders: (
    store_id: string,
    f: { status?: string; limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/supplier-orders",
    query: { store_id, status: f.status, ...page(f.limit, f.offset) },
  }),
  supplierOrder: (store_id: string, id: string): AcRequest => ({
    method: "GET",
    path: `/admin/ac/supplier-orders/${seg(id)}`,
    query: { store_id },
  }),
  ledgerEntries: (
    store_id: string,
    f: {
      kind?: string
      status?: string
      from?: string
      to?: string
      limit?: number
      offset?: number
    } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/finance/entries",
    query: {
      store_id,
      kind: f.kind,
      status: f.status,
      from: f.from,
      to: f.to,
      ...page(f.limit, f.offset),
    },
  }),
  ledgerCsv: (
    store_id: string,
    f: { from?: string; to?: string } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/finance/entries.csv",
    query: { store_id, from: f.from, to: f.to },
  }),
  reconciliationRun: (store_id: string, id: string): AcRequest => ({
    method: "GET",
    path: `/admin/ac/finance/reconciliations/${seg(id)}`,
    query: { store_id },
  }),
  returns: (
    store_id: string,
    f: { status?: string; limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/post-purchase/returns",
    query: { store_id, status: f.status, ...page(f.limit, f.offset) },
  }),
  /** Customer cancellation requests: order_ops rows in `cancellation_requested`. */
  cancelRequests: (
    store_id: string,
    f: { limit?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/order-ops",
    query: {
      store_id,
      status: "cancellation_requested",
      ...page(f.limit ?? 100),
    },
  }),
  /** All order operations of a store, newest first (4.1). */
  orderOps: (
    store_id: string,
    f: { status?: string; limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/order-ops",
    query: { store_id, status: f.status, ...page(f.limit, f.offset) },
  }),
  orderOpsStatus: (store_id: string): AcRequest => ({
    method: "GET",
    path: "/admin/ac/order-ops/status",
    query: { store_id },
  }),
  /** Privacy requests, earliest due first; the store comes from the header. */
  privacyRequests: (
    store_id: string,
    f: {
      status?: string
      kind?: string
      overdue?: boolean
      limit?: number
      offset?: number
    } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/privacy-requests",
    query: {
      status: f.status,
      kind: f.kind,
      overdue: f.overdue === undefined ? undefined : String(f.overdue),
      ...page(f.limit, f.offset),
    },
    headers: { [STORE_HEADER]: store_id },
  }),
  supportCases: (
    store_id: string,
    f: { status?: string; limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/support/cases",
    query: { status: f.status, ...page(f.limit, f.offset) },
    headers: { [STORE_HEADER]: store_id },
  }),
  supportQueue: (
    store_id: string,
    f: { reason?: string; limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/support/queue",
    query: { reason: f.reason, ...page(f.limit, f.offset) },
    headers: { [STORE_HEADER]: store_id },
  }),
  supportCase: (store_id: string, id: string): AcRequest => ({
    method: "GET",
    path: `/admin/ac/support/cases/${seg(id)}`,
    headers: { [STORE_HEADER]: store_id },
  }),
}

// ----- controls (all POST to existing routes) ------------------------------

export const actions = {
  validateLink: (store_id: string, link_id: string): AcRequest => ({
    method: "POST",
    path: "/admin/ac/validation/runs",
    body: { link_id, store_id },
  }),
  buildPackage: (store_id: string, link_id: string): AcRequest => ({
    method: "POST",
    path: "/admin/ac/launch/packages",
    body: { link_id, store_id },
  }),
  /** Only asks; a different signed-in admin decides (four-eyes stays as it is). */
  requestPackageApproval: (
    store_id: string,
    package_id: string,
    subject_type: "launch" | "publication"
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/launch/packages/${seg(package_id)}/approvals`,
    body: { subject_type, store_id },
  }),
  acceptPackage: (
    store_id: string,
    package_id: string,
    approval_id: string
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/launch/packages/${seg(package_id)}/accept`,
    body: { approval_id, store_id },
  }),
  publishPackage: (
    store_id: string,
    package_id: string,
    approval_id: string
  ): AcRequest => ({
    method: "POST",
    path: "/admin/ac/launch/publish",
    body: { package_id, approval_id, store_id },
  }),
  unpublishLink: (store_id: string, link_id: string): AcRequest => ({
    method: "POST",
    path: "/admin/ac/launch/unpublish",
    body: { link_id, store_id },
  }),
  /** "Acknowledge" = an investigated note on the exception's history (4.6). */
  acknowledgeException: (store_id: string, id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/exceptions/${seg(id)}/note`,
    body: { store_id, note_code: "investigated" },
  }),
  noteException: (
    store_id: string,
    id: string,
    note_code: NoteCode
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/exceptions/${seg(id)}/note`,
    body: { store_id, note_code },
  }),
  resolveException: (
    store_id: string,
    id: string,
    note_code: NoteCode
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/exceptions/${seg(id)}/resolve`,
    body: { store_id, note_code },
  }),
  dismissException: (
    store_id: string,
    id: string,
    note_code: NoteCode
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/exceptions/${seg(id)}/dismiss`,
    body: { store_id, note_code },
  }),
  decideActionApproval: (
    store_id: string,
    id: string,
    decision: ApprovalDecision,
    reason_code: string
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/governance/approvals/${seg(id)}/decide`,
    body: { decision, reason_code, store_id },
  }),
  decideReturn: (
    store_id: string,
    id: string,
    decision: ReturnDecision,
    reason_code: string,
    approval_id?: string
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/post-purchase/returns/${seg(id)}/decide`,
    body: approval_id
      ? { store_id, decision, reason_code, approval_id }
      : { store_id, decision, reason_code },
  }),
  decideCancel: (
    store_id: string,
    order_id: string,
    decision: CancelDecision,
    reason_code: string,
    approval_id?: string
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/order-ops/${seg(order_id)}/cancel-decision`,
    body: approval_id
      ? { store_id, decision, reason_code, approval_id }
      : { store_id, decision, reason_code },
  }),
  setPause: (
    scope: PauseScope,
    target: string | null,
    reason: string
  ): AcRequest => ({
    method: "POST",
    path: "/admin/ac/governance/pauses",
    body: target ? { scope, target, reason } : { scope, reason },
  }),
  liftPause: (
    scope: PauseScope,
    target: string | null,
    reason: string
  ): AcRequest => ({
    method: "POST",
    path: "/admin/ac/governance/pauses/lift",
    body: target ? { scope, target, reason } : { scope, reason },
  }),
  resolveReservation: (
    store_id: string,
    id: string,
    state: "confirmed" | "released",
    amount_minor?: number
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/governance/reservations/${seg(id)}/resolve`,
    body:
      amount_minor === undefined
        ? { state, store_id }
        : { state, amount_minor, store_id },
  }),
  reconcileSupplierOrder: (store_id: string, id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/supplier-orders/${seg(id)}/reconcile`,
    body: { store_id },
  }),
  runReconciliation: (
    store_id: string,
    from: string,
    to: string
  ): AcRequest => ({
    method: "POST",
    path: "/admin/ac/finance/reconciliations",
    body: { store_id, from, to },
  }),
  /** Stores and returns the measurement report; `from` and `to` are days (YYYY-MM-DD, Amsterdam, both included). */
  generateReport: (
    store_id: string,
    market: MeasurementMarket,
    from: string,
    to: string
  ): AcRequest => ({
    method: "POST",
    path: "/admin/ac/measurement/reports",
    body: { store_id, market, from, to },
  }),
  /**
   * Order refund VAT split `refund-split-v1` (4.7.1); the server does the
   * split. `idempotency_key` is one per form submit (reused on a retry);
   * `expected_previous_gross_minor` is the order's refund the admin saw,
   * so a stale submit is refused (409) instead of lowering the refund.
   */
  refundSplit: (
    store_id: string,
    order_id: string,
    gross_refund_minor: string,
    source_note_code: MeasurementNoteCode,
    idempotency_key: string,
    expected_previous_gross_minor?: string | null
  ): AcRequest => ({
    method: "POST",
    path: "/admin/ac/measurement/order-refunds",
    body: {
      store_id,
      order_id: seg(order_id),
      gross_refund_minor,
      ...(expected_previous_gross_minor != null
        ? { expected_previous_gross_minor }
        : {}),
      idempotency_key,
      source_note_code,
    },
  }),
  /** Apply an open price proposal; governance and approval stay with the route. */
  applyPriceProposal: (
    store_id: string,
    proposal_id: string,
    approval_id?: string | null
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/pricing/proposals/${seg(proposal_id)}/apply`,
    body: { store_id, ...(approval_id ? { approval_id } : {}) },
  }),
  rejectPriceProposal: (store_id: string, proposal_id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/pricing/proposals/${seg(proposal_id)}/reject`,
    body: { store_id },
  }),
  /** Records that this admin saw a pricing alert (append only, idempotent). */
  acknowledgePriceAlert: (store_id: string, alert_id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/pricing/alerts/${seg(alert_id)}/acknowledge`,
    body: { store_id },
  }),
  /** Creates a rollback proposal; apply it like any other proposal. */
  rollbackPrice: (store_id: string, history_id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/pricing/history/${seg(history_id)}/rollback`,
    body: { store_id },
  }),
  approveDraft: (
    store_id: string,
    case_id: string,
    message_id: string
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/support/cases/${seg(case_id)}/drafts/${seg(message_id)}/approve`,
    body: {},
    headers: { [STORE_HEADER]: store_id },
  }),
  /** Sends an approved reply to the case's verified contact (AG-010-36). */
  sendReply: (
    store_id: string,
    case_id: string,
    message_id: string,
    confirm_injection_review = false
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/support/cases/${seg(case_id)}/drafts/${seg(message_id)}/send`,
    body: confirm_injection_review ? { confirm_injection_review: true } : {},
    headers: { [STORE_HEADER]: store_id },
  }),
  /** Composes a draft from approved knowledge and verified order facts. */
  generateDraft: (store_id: string, case_id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/support/cases/${seg(case_id)}/drafts`,
    body: {},
    headers: { [STORE_HEADER]: store_id },
  }),
  /** A staff-written or edited draft; `dry_run` only runs the copy check. */
  manualDraft: (
    store_id: string,
    case_id: string,
    body: string,
    dry_run = false
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/support/cases/${seg(case_id)}/drafts/manual`,
    body: dry_run ? { body, dry_run: true } : { body },
    headers: { [STORE_HEADER]: store_id },
  }),
  resolveCase: (store_id: string, case_id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/support/cases/${seg(case_id)}/resolve`,
    body: {},
    headers: { [STORE_HEADER]: store_id },
  }),
  closeCase: (store_id: string, case_id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/support/cases/${seg(case_id)}/close`,
    body: {},
    headers: { [STORE_HEADER]: store_id },
  }),
  rejectDraft: (
    store_id: string,
    case_id: string,
    message_id: string,
    reason: (typeof DRAFT_REJECT_REASONS)[number]
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/support/cases/${seg(case_id)}/drafts/${seg(message_id)}/reject`,
    body: { reason },
    headers: { [STORE_HEADER]: store_id },
  }),
  /** Asks the orchestration to look at the order now (admin user only). */
  advanceOrder: (store_id: string, order_id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/order-ops/${seg(order_id)}/advance`,
    body: { store_id },
  }),
  /** Returns a blocked or manual-intervention order to its recorded state. */
  resumeOrder: (store_id: string, order_id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/order-ops/${seg(order_id)}/resume`,
    body: { store_id },
  }),
  /** verified -> in_progress (admin user only). */
  startPrivacyRequest: (store_id: string, id: string): AcRequest => ({
    method: "POST",
    path: `/admin/ac/privacy-requests/${seg(id)}/start`,
    body: {},
    headers: { [STORE_HEADER]: store_id },
  }),
  rejectPrivacyRequest: (
    store_id: string,
    id: string,
    reason: PrivacyRejectReason
  ): AcRequest => ({
    method: "POST",
    path: `/admin/ac/privacy-requests/${seg(id)}/reject`,
    body: { reason },
    headers: { [STORE_HEADER]: store_id },
  }),
}

/** Pause target rule (governance rules.ts): store needs a store id, action_category a category, the rest none. */
export function pauseTargetError(
  scope: PauseScope,
  target: string | null
): string | null {
  if (scope === "store")
    return target && /^[A-Za-z0-9_-]{1,128}$/.test(target)
      ? null
      : "target_store_required"
  if (scope === "action_category") {
    return target && (ACTION_CATEGORIES as readonly string[]).includes(target)
      ? null
      : "target_category_required"
  }
  return target ? "target_not_allowed" : null
}

/** Stable query key for a read (react-query). */
export function queryKey(req: AcRequest): readonly unknown[] {
  return ["ac", req.method, req.path, req.query ?? {}, req.headers ?? {}]
}
