import { meetsTarget, readMetric } from "./state"
import { isMetricKey, type BusinessState, type MetricKey } from "./types"

/**
 * Outcome evaluation and learning (6.8, brief deliverables 3 and 5). Pure.
 * An outcome compares the metric a decision targeted, as observed now, with
 * its target. Learning only proposes: a suggested rule change is a record
 * an owner decides; nothing here changes a rule, target or catalogue.
 */
export const EVALUATE_AFTER_MS = 24 * 60 * 60 * 1000
export const EVALUATE_GIVE_UP_MS = 7 * 24 * 60 * 60 * 1000
export const UNMET_STREAK_FOR_PROPOSAL = 3

export type Outcome =
  | {
      label: "actual"
      metric: MetricKey
      baseline: number
      observed: number
      target: { op: "max" | "min"; value: number }
      met: boolean
      observed_at: string
    }
  | { label: "unknown"; metric: MetricKey | null; reason: string }

type DecisionForOutcome = {
  created_at: Date | string
  expected_impact: unknown
}

function impactOf(
  v: unknown
): {
  metric: MetricKey
  baseline: number
  target: number
  direction: string
} | null {
  const e = v as Record<string, unknown> | null
  if (!e || typeof e !== "object") return null
  if (!isMetricKey(e.metric)) return null
  if (!Number.isSafeInteger(e.baseline) || !Number.isSafeInteger(e.target))
    return null
  if (e.direction !== "decrease" && e.direction !== "increase") return null
  return {
    metric: e.metric,
    baseline: e.baseline as number,
    target: e.target as number,
    direction: e.direction,
  }
}

/**
 * The outcome of a decision now, or null when it is not due yet (or the
 * source is unavailable and the give-up window has not passed).
 */
export function evaluateOutcome(
  decision: DecisionForOutcome,
  state: BusinessState,
  now: Date
): Outcome | null {
  const age = now.getTime() - new Date(decision.created_at).getTime()
  if (!(age >= EVALUATE_AFTER_MS)) return null
  const impact = impactOf(decision.expected_impact)
  if (!impact) {
    return { label: "unknown", metric: null, reason: "no_measurable_impact" }
  }
  const r = readMetric(state, impact.metric)
  if (!r.available) {
    if (age >= EVALUATE_GIVE_UP_MS) {
      return { label: "unknown", metric: impact.metric, reason: r.reason }
    }
    return null
  }
  const target = {
    op: impact.direction === "decrease" ? ("max" as const) : ("min" as const),
    value: impact.target,
  }
  return {
    label: "actual",
    metric: impact.metric,
    baseline: impact.baseline,
    observed: r.value,
    target,
    met: meetsTarget({ metric: impact.metric, ...target }, r.value),
    observed_at: r.observed_at,
  }
}

/**
 * A rule-change proposal when the latest outcomes of one rule (newest
 * first) were all evaluated and all unmet. Unknown outcomes break nothing
 * and count for nothing.
 */
export function suggestRuleChange(
  rule_id: string,
  recentNewestFirst: readonly { outcome_met: boolean | null }[]
): {
  rule_id: string
  change: "review_rule"
  reason_code: string
  evidence_count: number
} | null {
  const known = recentNewestFirst.filter((r) => r.outcome_met !== null)
  const streak = known.slice(0, UNMET_STREAK_FOR_PROPOSAL)
  if (
    streak.length === UNMET_STREAK_FOR_PROPOSAL &&
    streak.every((r) => r.outcome_met === false)
  ) {
    return {
      rule_id,
      change: "review_rule",
      reason_code: "unmet_outcome_streak",
      evidence_count: streak.length,
    }
  }
  return null
}
