import type { AlertCondition, AlertRule, Signals } from "./types"

export const SUPPORT_BACKLOG_COUNT = 20
export const SUPPORT_BACKLOG_MINUTES = 24 * 60
export const JOB_FAILURE_THRESHOLD = 3

const backendDown: AlertRule = {
  id: "backend_down",
  evaluate(s: Signals) {
    const n = s.ready_consecutive_failures ?? 0
    if (n < 2) return []
    return [
      {
        rule: "backend_down",
        severity: "SEV1",
        key: "ready",
        summary: "Backend /ready failed repeatedly",
        details: { consecutive_failures: n },
      },
    ]
  },
}

const jobFailures: AlertRule = {
  id: "job_failures",
  evaluate(s) {
    return Object.entries(s.job_failures ?? {})
      .filter(([, n]) => n >= JOB_FAILURE_THRESHOLD)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([job, n]): AlertCondition => ({
        rule: "job_failures",
        severity: "SEV2",
        key: job,
        summary: `Job ${job} keeps failing`,
        details: { job, failures: n },
      }))
  },
}

const paymentRefund: AlertRule = {
  id: "payment_refund_exceptions",
  evaluate(s) {
    const out: AlertCondition[] = []
    for (const [key, n, label] of [
      ["payment", s.open_payment_exceptions ?? 0, "payment"],
      ["refund", s.open_refund_exceptions ?? 0, "refund"],
    ] as const) {
      if (n > 0)
        out.push({
          rule: "payment_refund_exceptions",
          severity: "SEV1",
          key,
          summary: `Open ${label} exceptions need attention`,
          details: { open: n },
        })
    }
    return out
  },
}

const reconciliation: AlertRule = {
  id: "reconciliation_mismatch",
  evaluate(s) {
    const n = s.reconciliation_discrepancies ?? 0
    return n > 0
      ? [
          {
            rule: "reconciliation_mismatch",
            severity: "SEV2",
            key: "discrepancies",
            summary: "Reconciliation found discrepancies",
            details: { discrepancies: n },
          },
        ]
      : []
  },
}

const supportBacklog: AlertRule = {
  id: "support_backlog",
  evaluate(s) {
    const open = s.support_open ?? 0
    const oldest = s.support_oldest_minutes ?? 0
    if (
      open < SUPPORT_BACKLOG_COUNT &&
      !(open > 0 && oldest >= SUPPORT_BACKLOG_MINUTES)
    )
      return []
    return [
      {
        rule: "support_backlog",
        severity: "SEV3",
        key: "queue",
        summary: "Support queue backlog",
        details: { open, oldest_minutes: oldest },
      },
    ]
  },
}

const governancePause: AlertRule = {
  id: "governance_pause",
  evaluate(s) {
    return [...new Set(s.active_pauses ?? [])]
      .sort()
      .map((scope): AlertCondition => ({
        rule: "governance_pause",
        severity: "SEV2",
        key: scope,
        summary: `Governance pause active: ${scope}`,
        details: { scope },
      }))
  },
}

export const OSS_WARN_BP = 8000
export const BACKUP_MAX_HOURS = 26
const RB = "docs/operations/incidents/"

const count = (
  id: AlertRule["id"],
  pick: (s: Signals) => number | undefined,
  severity: AlertCondition["severity"],
  summary: string,
  file: string
): AlertRule => ({
  id,
  evaluate(s) {
    const n = pick(s) ?? 0
    return n > 0
      ? [
          {
            rule: id,
            severity,
            key: "open",
            summary: `${summary} Runbook: ${RB}${file}`,
            details: { open: n, runbook: RB + file },
          },
        ]
      : []
  },
})

const disputeOpened = count("dispute_opened", (s) => s.open_disputes, "SEV1", "Stripe dispute open: answer before the deadline.", "dispute.md")
const shipmentAfterCancel = count("shipment_after_cancel", (s) => s.open_shipment_after_cancel, "SEV1", "Supplier shipped a cancelled order.", "shipment-after-cancel.md")
const oversell = count("oversell", (s) => s.open_oversell, "SEV2", "Oversell detected.", "oversell.md")

const ossThreshold: AlertRule = {
  id: "oss_threshold",
  evaluate(s) {
    const bp = s.oss_threshold_bp
    if (bp === undefined || bp < OSS_WARN_BP) return []
    return [
      {
        rule: "oss_threshold",
        severity: bp >= 10000 ? "SEV2" : "SEV3",
        key: bp >= 10000 ? "over" : "near",
        summary: `EU OSS threshold at ${Math.floor(bp / 100)} %. Runbook: ${RB}oss-threshold.md`,
        details: { threshold_bp: bp, runbook: RB + "oss-threshold.md" },
      },
    ]
  },
}

const backupStale: AlertRule = {
  id: "backup_stale",
  evaluate(s) {
    const age = s.backup_age_hours
    if (!s.backup_failed_marker && !(age !== undefined && age > BACKUP_MAX_HOURS))
      return []
    return [
      {
        rule: "backup_stale",
        severity: "SEV2",
        key: "backup",
        summary: `Backup failed or older than ${BACKUP_MAX_HOURS} h. Runbook: ${RB}backup-stale.md`,
        details: {
          age_hours: age ?? -1,
          failed: s.backup_failed_marker ? 1 : 0,
          runbook: RB + "backup-stale.md",
        },
      },
    ]
  },
}

export const DEFAULT_RULES: AlertRule[] = [
  backendDown,
  jobFailures,
  paymentRefund,
  reconciliation,
  supportBacklog,
  governancePause,
  disputeOpened,
  shipmentAfterCancel,
  oversell,
  ossThreshold,
  backupStale,
]
