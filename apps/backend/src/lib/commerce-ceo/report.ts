import { RULES_VERSION } from "./rules"
import {
  BUSINESS_AREAS,
  type BusinessState,
  type Label,
  type ReportKind,
} from "./types"

/**
 * Daily and weekly reports (6.8, brief deliverable 6). Pure. Every value
 * carries a label (2.5): source metrics are `actual` or `unknown`, expected
 * impacts are `estimated`, outcomes not yet evaluated are `pending`.
 * Reports are records only: building one sends nothing.
 */
const DAY_MS = 24 * 60 * 60 * 1000
export const REPORT_MAX_ITEMS = 50

/** UTC period that contains `at`: a day, or the ISO week starting Monday. */
export function periodFor(
  kind: ReportKind,
  at: Date
): { start: Date; end: Date } {
  const day = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate())
  if (kind === "daily")
    return { start: new Date(day), end: new Date(day + DAY_MS) }
  const weekday = (new Date(day).getUTCDay() + 6) % 7 // Monday = 0
  const start = day - weekday * DAY_MS
  return { start: new Date(start), end: new Date(start + 7 * DAY_MS) }
}

/** The last complete period before `at` (what a scheduled job reports on). */
export function previousPeriod(
  kind: ReportKind,
  at: Date
): { start: Date; end: Date } {
  const current = periodFor(kind, at)
  return periodFor(kind, new Date(current.start.getTime() - 1))
}

export type ReportDecision = {
  id: string
  agent_id: string
  trigger: string
  objective_version: string
  execution_status: string
  expected_impact: Record<string, unknown>
  outcome: Record<string, unknown> | null
  created_at: Date | string
}

export type ReportCycle = { status: string; kind: string }

export type ReportInput = {
  kind: ReportKind
  store_id: string
  period: { start: Date; end: Date }
  generated_at: Date
  state: BusinessState
  decisions: readonly ReportDecision[]
  decisions_total: number
  cycles: readonly ReportCycle[]
  proposals_pending: number
}

function countBy<T>(
  items: readonly T[],
  key: (t: T) => string
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const i of items) out[key(i)] = (out[key(i)] ?? 0) + 1
  return out
}

function actualOf(
  outcome: Record<string, unknown> | null
): Record<string, unknown> & { label: Label } {
  if (!outcome) return { label: "pending" }
  if (outcome.label === "actual") {
    return {
      label: "actual",
      observed: outcome.observed,
      met: outcome.met,
      observed_at: outcome.observed_at,
    }
  }
  return { label: "unknown", reason: outcome.reason ?? "unknown" }
}

export function buildReport(input: ReportInput) {
  const items = input.decisions.slice(0, REPORT_MAX_ITEMS)
  return {
    kind: input.kind,
    store_id: input.store_id,
    period: {
      start: input.period.start.toISOString(),
      end: input.period.end.toISOString(),
    },
    generated_at: input.generated_at.toISOString(),
    rules_version: RULES_VERSION,
    state: {
      label_note:
        "metrics are actual as read at observed_at, when the report was generated (for a past period this is the state at generation, not at period end); unavailable sources are unknown, not zero",
      generated_at: input.state.generated_at,
      sources: input.state.sources.map((s) => ({
        source: s.source,
        status: s.status,
        label: s.label,
        observed_at: s.observed_at,
        ...(s.reason ? { reason: s.reason } : {}),
        metrics: s.metrics,
      })),
    },
    /** The 19 areas of section 40: which source answers, and whether it was readable. */
    areas: Object.entries(BUSINESS_AREAS).map(([area, source]) => {
      const s = input.state.sources.find((x) => x.source === source)
      return {
        area,
        source,
        status: s?.status ?? "unavailable",
        label: s?.label ?? "unknown",
        observed_at: s?.observed_at ?? null,
        ...(s?.reason ? { reason: s.reason } : {}),
      }
    }),
    decisions: {
      total: input.decisions_total,
      listed: items.length,
      truncated: input.decisions_total > items.length,
      /** by_agent and by_execution_status count the decisions read (at most 100), not total. */
      breakdown_of: input.decisions.length,
      by_agent: countBy(input.decisions, (d) => d.agent_id),
      by_execution_status: countBy(input.decisions, (d) => d.execution_status),
    },
    actual_vs_estimated: items.map((d) => ({
      decision_id: d.id,
      agent_id: d.agent_id,
      trigger: d.trigger,
      objective_version: d.objective_version,
      estimated: { ...d.expected_impact, label: "estimated" as const },
      actual: actualOf(d.outcome),
    })),
    cycles: {
      /** At most the period's latest 100 cycles are counted. */
      total: input.cycles.length,
      by_status: countBy(input.cycles, (c) => c.status),
      by_kind: countBy(input.cycles, (c) => c.kind),
    },
    learning: { proposals_pending: input.proposals_pending },
  }
}

export type ReportBody = ReturnType<typeof buildReport>
