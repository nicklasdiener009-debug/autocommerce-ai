import { CHECKS, type CheckId } from "../checks"
import type { CheckResult, CheckStatus } from "../types"
import { STATUS_ORDER, cmp, sorted, toResult, worstOf } from "./helpers"

/**
 * Stage 11: readiness and the run status (product-lifecycle.md section 7.1).
 * The run takes the worst status of its mandatory checks in the order
 * failed, blocked, requires_owner_approval, pending, passed_with_warnings,
 * passed. No check result is `pending`: a check that is absent is `blocked`.
 */

export const READINESS_ID = "readiness.all_mandatory" as const

export function readiness(results: readonly CheckResult[]): {
  result: CheckResult
  status: CheckStatus
} {
  const byId = new Map<string, CheckResult[]>()
  for (const r of results)
    byId.set(r.check_id, [...(byId.get(r.check_id) ?? []), r])

  const expected = (Object.keys(CHECKS) as CheckId[]).filter(
    (id) => id !== READINESS_ID
  )
  const known = new Set<string>(expected)
  const statuses: CheckStatus[] = []
  const absent: string[] = []
  const notPassed: { check_id: string; status: CheckStatus }[] = []
  const invalidOptional: string[] = []
  let warnings = 0

  for (const id of expected) {
    const rows = byId.get(id) ?? []
    if (rows.length === 0) {
      // A check we expected but did not get is missing evidence.
      absent.push(id)
      if (CHECKS[id].mandatory) statuses.push("blocked")
      continue
    }
    const status = worstOf(rows.map((r) => r.status))
    if (CHECKS[id].mandatory) {
      statuses.push(status)
      if (status !== "passed" && status !== "passed_with_warnings")
        notPassed.push({ check_id: id, status })
    } else if (status === "passed_with_warnings") {
      warnings++
    } else if (status !== "passed") {
      // Optional checks may only pass or warn; anything else is a bug upstream.
      invalidOptional.push(id)
      statuses.push("blocked")
    }
  }

  const status: CheckStatus = (() => {
    const worst = worstOf(statuses)
    return worst === "passed" && warnings > 0 ? "passed_with_warnings" : worst
  })()

  const duplicates = sorted(
    [...byId.entries()].filter(([, l]) => l.length > 1).map(([id]) => id)
  )
  const unexpected = sorted([...byId.keys()].filter((id) => !known.has(id)))
  const details = {
    absent: sorted(absent),
    not_passed: notPassed.sort((a, b) => cmp(a.check_id, b.check_id)),
    optional_with_invalid_status: sorted(invalidOptional),
    duplicate_results: duplicates,
    ignored_results: unexpected,
    optional_warnings: warnings,
    order: STATUS_ORDER,
  }
  const message =
    status === "passed" || status === "passed_with_warnings"
      ? "All mandatory checks passed."
      : `Not ready: ${notPassed.length + absent.length + invalidOptional.length} check(s) are not passed or missing.`
  return {
    result: toResult(READINESS_ID, {
      status,
      evidence: "verified",
      message,
      details,
    }),
    status,
  }
}
