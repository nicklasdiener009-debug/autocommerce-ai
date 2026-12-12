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
    subject_id: string
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/approvals",
    query: { subject_type, subject_id, ...page(20) },
  }),
  alerts: (): AcRequest => ({
    method: "GET",
    path: "/admin/ac/alerts",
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
  supportCases: (
    store_id: string,
    f: { status?: string; limit?: number; offset?: number } = {}
  ): AcRequest => ({
    method: "GET",
    path: "/admin/ac/support/cases",
    query: { status: f.status, ...page(f.limit, f.offset) },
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
