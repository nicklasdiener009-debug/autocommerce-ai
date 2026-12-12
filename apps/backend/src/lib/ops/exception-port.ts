/**
 * Exception port (commerce-operations.md 4.6, frozen v1). CEO-owned.
 * Packages that need to open an operational exception depend on this type,
 * not on the ops_exception module. Routes, workflow steps and jobs resolve the
 * module from the app container under EXCEPTION_PORT_KEY and pass it on.
 */
export type ExceptionSeverity = "low" | "medium" | "high" | "critical"

export type ExceptionKind =
  | "payment_uncertain"
  | "supplier_submission_uncertain"
  | "supplier_rejected"
  | "no_eligible_supplier"
  | "inventory_shortage"
  | "price_changed"
  | "shipment_delayed"
  | "tracking_missing"
  | "cancellation_conflict"
  | "refund_failed"
  | "reconciliation_discrepancy"
  | "risk_review"
  | "governance_denied"
  | "budget_overrun"
  | "operating_cycle_failed"

export type OpenExceptionInput = {
  kind: ExceptionKind
  severity: ExceptionSeverity
  store_id: string
  order_id?: string | null
  subject_type: string
  subject_id: string
  /** One open exception per problem: same key while open returns the existing one. */
  dedupe_key: string
  reason_code: string
  /** No personal data. */
  evidence: Record<string, unknown>
  responsible_role: string
  recommended_action: string
  retry_eligible: boolean
  max_attempts?: number
  approval_required: boolean
}

export interface ExceptionPort {
  open(input: OpenExceptionInput): Promise<{ id: string; created: boolean }>
}

export const EXCEPTION_PORT_KEY = "ops_exception"

/**
 * Test double that records what was opened, deduped on dedupe_key. It checks
 * every input with the real ops_exception rules (`checkOpenInput`), so a caller
 * whose input the real module would refuse fails in the fake too (AG-015-02c:
 * pricing alerts passed prose and a `|` key against a lenient fake for weeks).
 */
export class RecordingExceptionPort implements ExceptionPort {
  readonly opened: OpenExceptionInput[] = []
  async open(input: OpenExceptionInput) {
    // lazy: the module's rules import from lib/ops
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../../modules/ops-exception/rules").checkOpenInput(input)
    const index = this.opened.findIndex(
      (e) => e.dedupe_key === input.dedupe_key
    )
    if (index >= 0) {
      return { id: `exc_${index + 1}`, created: false }
    }
    this.opened.push(input)
    return { id: `exc_${this.opened.length}`, created: true }
  }
}
