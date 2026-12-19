/**
 * Single-owner approval rules (B168-04b, lead DEC, IR-W2-210 H1).
 *
 * 1. Agent or system requests: the owner approves them in one step.
 * 2. Requests the owner started (a manual refund, a support reply or a
 *    marketing approval the owner wrote): one-click self-approval stays
 *    refused. The owner may self-confirm after a cooling-off period with a
 *    fresh password check (step-up); two audit rows flag it self_confirmed.
 * 3. Governance changes, budget raises and the live-mode flip: a pending
 *    change, a fixed 15-minute delay and a typed phrase, never one click.
 *
 * Pure rules only; the step-up check and the audit rows live in
 * src/api/admin/ac/self-confirm.ts.
 */

/** Reason code stored on an approval the owner self-confirmed. Reserved. */
export const SELF_CONFIRMED = "self_confirmed"

const DEFAULT_COOLING_MIN = 10
const MIN_COOLING_MIN = 1
const MAX_COOLING_MIN = 1440

/**
 * Cooling-off before an owner may self-confirm their own request.
 * AC_SELF_CONFIRM_COOLING_MINUTES (whole minutes, 1..1440, default 10). It
 * can never be switched off: below 1 reads as 1.
 */
export function coolingMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AC_SELF_CONFIRM_COOLING_MINUTES
  const n = raw === undefined ? NaN : Number.parseInt(raw, 10)
  const min = Number.isFinite(n)
    ? Math.min(MAX_COOLING_MIN, Math.max(MIN_COOLING_MIN, n))
    : DEFAULT_COOLING_MIN
  return min * 60_000
}

export function coolingUntil(
  created_at: Date,
  env: NodeJS.ProcessEnv = process.env
): Date {
  return new Date(created_at.getTime() + coolingMs(env))
}

/** Fixed delay for critical changes (lead DEC); not configurable. */
export const CRITICAL_DELAY_MS = 15 * 60_000
/** A pending critical change lapses after a day. */
export const CRITICAL_TTL_S = 24 * 3600

/** The phrase the owner types to confirm each kind of critical change. */
export const CRITICAL_PHRASES = {
  governance_change: "CHANGE GOVERNANCE",
  budget_raise: "RAISE BUDGET",
  live_mode: "GO LIVE",
} as const
export type CriticalKind = keyof typeof CRITICAL_PHRASES

const CRITICAL_PREFIX = "critical."

/** Action name stored on the pending change; never in the action catalogue. */
export const criticalAction = (kind: CriticalKind) =>
  `${CRITICAL_PREFIX}${kind}`

export function criticalKindOf(action: string): CriticalKind | null {
  if (!action.startsWith(CRITICAL_PREFIX)) return null
  const kind = action.slice(CRITICAL_PREFIX.length)
  return Object.prototype.hasOwnProperty.call(CRITICAL_PHRASES, kind)
    ? (kind as CriticalKind)
    : null
}

export const isCriticalAction = (action: string) =>
  action.startsWith(CRITICAL_PREFIX)

/**
 * B183-08 fix round (lead DEC): a lifecycle approval (launch, publication)
 * that the owner requested is a governance change. An agent's request is
 * approved by the owner in one step; the owner's own request is confirmed
 * only by the requester, after CRITICAL_DELAY_MS, with this typed phrase and
 * the password typed again.
 */
export function ownApprovalPhrase(subject_type: string): string {
  return `APPROVE ${subject_type.toUpperCase()}`
}
