import { CHECKS, type CheckId } from "../checks"
import type {
  CheckResult,
  CheckStatus,
  EvidenceClass,
  ValidationInputs,
} from "../types"

/**
 * What a rule decides; `index.ts` adds the check ID, stage and mandatory flag
 * from the catalogue. Pure data, no I/O.
 */
export type Outcome = {
  status: CheckStatus
  evidence: EvidenceClass
  message: string
  details: Record<string, unknown>
}
export type Rule = (i: ValidationInputs) => Outcome

export const outcome = (
  status: CheckStatus,
  evidence: EvidenceClass,
  message: string,
  details: Record<string, unknown> = {}
): Outcome => ({ status, evidence, message, details })

/** Missing evidence: never a pass, never a defect (section 7.1). */
export const blocked = (
  message: string,
  details: Record<string, unknown> = {}
): Outcome => outcome("blocked", "unknown", message, details)

/** Worst first. `pending` and `expired` belong to runs, not checks. */
export const STATUS_ORDER: readonly CheckStatus[] = [
  "failed",
  "blocked",
  "requires_owner_approval",
  "passed_with_warnings",
  "passed",
]

/** The worst of the statuses; `passed` when there are none. */
export function worstOf(statuses: readonly CheckStatus[]): CheckStatus {
  let worst: CheckStatus = "passed"
  for (const s of statuses) {
    if (STATUS_ORDER.indexOf(s) < STATUS_ORDER.indexOf(worst)) worst = s
  }
  return worst
}

export function toResult(id: CheckId, o: Outcome): CheckResult {
  const { stage, mandatory } = CHECKS[id]
  // An optional check can only pass or warn (section 7.1).
  const status: CheckStatus =
    mandatory || o.status === "passed" || o.status === "passed_with_warnings"
      ? o.status
      : "passed_with_warnings"
  return {
    check_id: id,
    stage,
    mandatory,
    status,
    evidence: o.evidence,
    details: o.details,
    message: o.message,
  }
}

export const isBlank = (s: string | null | undefined): boolean =>
  s == null || s.trim() === ""

/** A decimal integer string (optionally negative) as a bigint, else null. */
export function parseMinor(s: string | null | undefined): bigint | null {
  if (typeof s !== "string" || !/^-?\d+$/.test(s.trim())) return null
  return BigInt(s.trim())
}

/** Milliseconds for an ISO time, or null when missing or unparsable. */
export function parseTime(s: string | null | undefined): number | null {
  if (!s) return null
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : t
}

export const cmp = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0

export const sorted = (xs: readonly string[]): string[] => [...xs].sort(cmp)

/** Observation inside `[now - maxAgeMinutes, now]`; unknown or future is not fresh. */
export function isFresh(
  observedAt: string | null,
  now: string,
  maxAgeMinutes: number
): boolean {
  const t = parseTime(observedAt)
  const n = parseTime(now)
  if (t === null || n === null) return false
  const ageMs = n - t
  return ageMs >= 0 && ageMs <= maxAgeMinutes * 60_000
}
