/**
 * Alerting (AG-015-21, docs/operations/observability.md section 3). Pure
 * domain code: rules read a Signals snapshot, the engine dedupes and rate
 * limits, sinks deliver. No personal data: alerts carry rule ids, counts and
 * opaque ids only.
 */
export type AlertSeverity = "SEV1" | "SEV2" | "SEV3"

export type AlertRuleId =
  | "backend_down"
  | "job_failures"
  | "payment_refund_exceptions"
  | "reconciliation_mismatch"
  | "support_backlog"
  | "governance_pause"
  | "promotion_overrun"

/** Snapshot of facts collected by the caller (probe, job). Missing = unknown. */
export type Signals = {
  /** Consecutive failed GET /ready probes. */
  ready_consecutive_failures?: number
  /** Failures per job name in the window. */
  job_failures?: Record<string, number>
  /** Open ops_exception counts by kind, severity high or critical only. */
  open_payment_exceptions?: number
  open_refund_exceptions?: number
  /** Reconciliation discrepancies currently open. */
  reconciliation_discrepancies?: number
  /** Open support tickets and the age (minutes) of the oldest. */
  support_open?: number
  support_oldest_minutes?: number
  /** Paid orders honoured over a promotion usage limit in the window (B126-02). */
  promotion_overruns?: number
  /** Active governance pauses (scope names). */
  active_pauses?: string[]
}

export type AlertCondition = {
  rule: AlertRuleId
  severity: AlertSeverity
  /** Distinguishes independent problems under one rule (e.g. a job name). */
  key: string
  summary: string
  details: Record<string, string | number>
}

export type AlertRule = {
  id: AlertRuleId
  evaluate(signals: Signals): AlertCondition[]
}

export type Alert = AlertCondition & {
  kind: "firing" | "recovered"
  at: string
}

export interface AlertSink {
  readonly id: string
  deliver(alert: Alert): Promise<void>
}
