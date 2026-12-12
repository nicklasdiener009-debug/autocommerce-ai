/**
 * Runtime commerce CEO vocabulary (commerce-operations.md 6.7, 6.8, DRAFT
 * wave 2, AG-011-02). Pure; no I/O. This is the product's runtime CEO, not
 * the development CEO of the repository (CLAUDE.md, D-034).
 */

/** Evidence labels (contract 2.5). */
export const LABELS = [
  "actual",
  "estimated",
  "pending",
  "incomplete",
  "simulated",
  "unknown",
] as const
export type Label = (typeof LABELS)[number]

/** Sources of the business state read model (6.8). */
export const STATE_SOURCES = [
  "orders",
  "supplier_orders",
  "exceptions",
  "ledger",
  "support",
  "campaigns",
] as const
export type StateSource = (typeof STATE_SOURCES)[number]

export type MetricDirection = "lower_is_better" | "higher_is_better"

/** Every metric an objective can target, with its source and good direction. */
export const METRICS = {
  "orders.count_24h": { source: "orders", direction: "higher_is_better" },
  "orders.count_7d": { source: "orders", direction: "higher_is_better" },
  "supplier_orders.attention_count": {
    source: "supplier_orders",
    direction: "lower_is_better",
  },
  "supplier_orders.awaiting_approval_count": {
    source: "supplier_orders",
    direction: "lower_is_better",
  },
  "exceptions.open_count": {
    source: "exceptions",
    direction: "lower_is_better",
  },
  "exceptions.high_open_count": {
    source: "exceptions",
    direction: "lower_is_better",
  },
  "ledger.estimated_entries_7d": {
    source: "ledger",
    direction: "lower_is_better",
  },
  "ledger.pending_entries_7d": {
    source: "ledger",
    direction: "lower_is_better",
  },
  "support.open_cases": { source: "support", direction: "lower_is_better" },
  "support.escalated_cases": {
    source: "support",
    direction: "lower_is_better",
  },
} as const satisfies Record<
  string,
  { source: StateSource; direction: MetricDirection }
>
export type MetricKey = keyof typeof METRICS
export const METRIC_KEYS = Object.freeze(
  Object.keys(METRICS)
) as readonly MetricKey[]

export function isMetricKey(v: unknown): v is MetricKey {
  return (
    typeof v === "string" && Object.prototype.hasOwnProperty.call(METRICS, v)
  )
}

export type MetricValue = { value: number; label: Label }

/** One source as the read model saw it. Unavailable is never shown as zero. */
export type SourceSnapshot = {
  source: StateSource
  status: "available" | "unavailable"
  /** ISO time the source was read; null when it could not be read. */
  observed_at: string | null
  label: Label
  /** Machine reason when unavailable (e.g. "source_not_installed"). */
  reason?: string
  metrics: Partial<Record<MetricKey, MetricValue>>
}

export type BusinessState = {
  store_id: string
  generated_at: string
  sources: SourceSnapshot[]
}

/** Objective targets (versioned per store and key). */
export type ObjectiveTarget = {
  metric: MetricKey
  op: "max" | "min"
  value: number
}

export const DECISION_EXECUTION_STATUSES = [
  "recorded",
  "awaiting_approval",
  "approved",
  "rejected",
  "expired",
  "cancelled",
  "blocked",
] as const
export type DecisionExecutionStatus =
  (typeof DECISION_EXECUTION_STATUSES)[number]

export const CYCLE_KINDS = ["manual", "scheduled"] as const
export type CycleKind = (typeof CYCLE_KINDS)[number]

export const CYCLE_STATUSES = [
  "running",
  "completed",
  "paused",
  "limit_reached",
  "dead_lettered",
] as const
export type CycleStatus = (typeof CYCLE_STATUSES)[number]

export const PROPOSAL_STATUSES = [
  "none",
  "proposed",
  "accepted",
  "rejected",
] as const
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number]

export const REPORT_KINDS = ["daily", "weekly"] as const
export type ReportKind = (typeof REPORT_KINDS)[number]

export type Risk = "low" | "medium" | "high"

/** Bounds of an operating cycle (6.8, brief deliverable 4). */
export const CYCLE_LIMITS = {
  default_max_steps: 10,
  max_max_steps: 50,
  default_max_runtime_ms: 60_000,
  max_max_runtime_ms: 300_000,
  min_max_runtime_ms: 1_000,
  /** A running cycle older than its runtime plus this is stale (crashed). */
  stale_grace_ms: 60_000,
  /** Approvals synced and outcomes evaluated per cycle. */
  batch: 20,
} as const

export const ID = /^[A-Za-z0-9_-]{1,128}$/
export const CODE = /^[a-z][a-z0-9_]{0,63}$/
export const OBJECTIVE_KEY = /^[a-z][a-z0-9_]{1,47}$/
export const DECISION_REF = /^D-\d{3,4}$/
