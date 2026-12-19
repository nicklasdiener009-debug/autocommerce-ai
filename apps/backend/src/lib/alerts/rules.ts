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

/**
 * B126-02 (decision F1): a paid order ran over a promotion's usage limit and
 * was honoured at the paid price; the limit was raised to fit it. The owner
 * checks the promotion (end it, or accept the extra use). Fires while any
 * overrun is in the 24 h window.
 */
const promotionOverrun: AlertRule = {
  id: "promotion_overrun",
  evaluate(s) {
    const n = s.promotion_overruns ?? 0
    return n > 0
      ? [
          {
            rule: "promotion_overrun",
            severity: "SEV2",
            key: "usage_limit",
            summary: "Paid orders went over a promotion usage limit",
            details: { overruns: n },
          },
        ]
      : []
  },
}

export const DEFAULT_RULES: AlertRule[] = [
  backendDown,
  jobFailures,
  paymentRefund,
  reconciliation,
  supportBacklog,
  governancePause,
  promotionOverrun,
]
