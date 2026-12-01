import type { RunCounts, RunStatus, SupplierHealth } from "../contract"

/**
 * Run status and supplier health rules (supplier-pipeline.md section 11).
 * Pure functions: the orchestrator, scheduler and tests share them.
 */

export const DEFAULT_QUARANTINE_FAIL_RATIO = 0.2
/** Consecutive failed runs that turn an active supplier into `failing`. */
export const FAILING_AFTER = 3

export const emptyCounts = (): RunCounts => ({
  fetched: 0,
  valid: 0,
  quarantined: 0,
  applied: 0,
  unchanged: 0,
  stale: 0,
  failed: 0,
})

/**
 * `succeeded` only if the fetch completed, nothing failed to apply and the
 * quarantine share is under the ratio. Otherwise `partial` when something was
 * applied or confirmed unchanged (or, for a validation run, validated), else
 * `failed`. Never `succeeded` after a fetch error.
 */
export function decideStatus(input: {
  counts: RunCounts
  fetch_complete: boolean
  aborted: boolean
  validation_only: boolean
  fail_ratio?: number
  /** A run-level error such as `empty_feed` or `capability_missing`. */
  fatal?: boolean
  /** Valid records that could not be used (`not_linked`); count like quarantine. */
  unusable?: number
}): RunStatus {
  const { counts: c } = input
  const ratio = input.fail_ratio ?? DEFAULT_QUARANTINE_FAIL_RATIO
  if (input.fatal) return "failed"
  const share =
    c.fetched > 0 ? (c.quarantined + (input.unusable ?? 0)) / c.fetched : 0
  const problem =
    !input.fetch_complete || input.aborted || c.failed > 0 || share >= ratio
  if (!problem) return "succeeded"
  const progressed = input.validation_only
    ? c.valid > 0
    : c.applied + c.unchanged > 0
  return progressed ? "partial" : "failed"
}

/** Number of newest runs (newest first) that failed in a row. */
export function consecutiveFailures(statusesNewestFirst: RunStatus[]): number {
  let n = 0
  for (const s of statusesNewestFirst) {
    if (s === "running" || s === "queued") continue
    if (s !== "failed") break
    n += 1
  }
  return n
}

/**
 * Health from the latest finished run per domain and the failure streak:
 * failing after FAILING_AFTER consecutive failures, healthy when every
 * domain's latest run succeeded, degraded otherwise.
 */
export function healthFrom(
  latestPerDomain: RunStatus[],
  failureStreak: number
): SupplierHealth {
  if (failureStreak >= FAILING_AFTER) return "failing"
  if (!latestPerDomain.length) return "unknown"
  return latestPerDomain.every((s) => s === "succeeded")
    ? "healthy"
    : "degraded"
}
