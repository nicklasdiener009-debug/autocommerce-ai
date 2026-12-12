import { MedusaError } from "@medusajs/framework/utils"
import { divRoundHalfUp } from "../ops/money"

/**
 * Support analytics (AG-010-02, owner prompt section 28). Pure aggregation
 * over support cases, messages and history read through the support
 * service. Output holds counts, rates and durations only: no message text,
 * no address, no order id, no admin id.
 *
 * Every value carries a label (contract 2.5): `actual` when it is computed
 * from every case in the window, `incomplete` when the case read stopped at
 * its cap, `pending` when nothing has happened yet that the metric measures
 * (no decided draft, no response), `unknown` (with reason) when the window
 * holds no case.
 *
 * Time to first response = case creation to the first draft an admin
 * approved (its approval time). Sending is governance level 0 (contract
 * 5.4), so a real send time does not exist yet; the definition says so.
 */

export type MetricLabel = "actual" | "incomplete" | "pending" | "unknown"

export type Metric = {
  value: number | null
  label: MetricLabel
  reason?: string
}

export type AnalyticsCase = {
  id: string
  language: string
  category: string | null
  status: string
  escalation_reasons: readonly string[]
  created_at: Date
}

export type AnalyticsMessage = {
  case_id: string
  direction: string
  approved_at: Date | null
  rejected_at: Date | null
}

export type AnalyticsEvent = { case_id: string; type: string }

export type SupportAnalyticsInput = {
  window: { from: Date; to: Date }
  cases: readonly AnalyticsCase[]
  messages: readonly AnalyticsMessage[]
  events: readonly AnalyticsEvent[]
  /** false when the reader stopped at its cap (labels become `incomplete`). */
  complete: boolean
  now: Date
}

export type CountRow = { key: string; count: number }

export type SupportAnalytics = {
  window: { from: string; to: string }
  generated_at: string
  cases_total: Metric
  volume_by_category: { rows: CountRow[]; label: MetricLabel; reason?: string }
  volume_by_language: { rows: CountRow[]; label: MetricLabel; reason?: string }
  time_to_first_response: {
    definition: string
    responded_cases: number
    awaiting_cases: number
    median_seconds: Metric
    p90_seconds: Metric
  }
  escalation_rate_bp: Metric & { escalated_cases: number }
  draft_approval_rate_bp: Metric & {
    approved: number
    rejected: number
    pending: number
  }
}

export const FIRST_RESPONSE_DEFINITION =
  "Seconds from case creation to the approval of the first draft by an admin user; sending is not live (governance level 0), so no send time exists."

const UNCLASSIFIED = "unclassified"

/** Nearest-rank percentile of sorted integers (p in 1..100). */
export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length)
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "empty")
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
  return sorted[Math.min(rank, sorted.length) - 1]
}

function counts(values: readonly string[]): CountRow[] {
  const m = new Map<string, number>()
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1)
  return [...m.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}

export function computeSupportAnalytics(
  input: SupportAnalyticsInput
): SupportAnalytics {
  const { from, to } = input.window
  const cases = input.cases.filter(
    (c) =>
      c.created_at.getTime() >= from.getTime() &&
      c.created_at.getTime() < to.getTime()
  )
  const ids = new Set(cases.map((c) => c.id))
  const messages = input.messages.filter((m) => ids.has(m.case_id))
  const events = input.events.filter((e) => ids.has(e.case_id))
  const base: MetricLabel = input.complete ? "actual" : "incomplete"
  const baseReason = input.complete ? undefined : "case_read_capped"
  const n = cases.length
  const empty = n === 0
  const none = (): Metric => ({
    value: null,
    label: "unknown",
    reason: "no_cases_in_window",
  })
  const withLabel = (value: number | null, pendingReason: string): Metric =>
    value === null
      ? { value: null, label: "pending", reason: pendingReason }
      : { value, label: base, ...(baseReason ? { reason: baseReason } : {}) }

  // First approved draft per case.
  const firstApproved = new Map<string, number>()
  for (const m of messages) {
    if (m.direction !== "outbound_approved" || !m.approved_at) continue
    const t = m.approved_at.getTime()
    const prev = firstApproved.get(m.case_id)
    if (prev === undefined || t < prev) firstApproved.set(m.case_id, t)
  }
  const durations = cases
    .filter((c) => firstApproved.has(c.id))
    .map((c) =>
      Math.max(
        0,
        Math.floor((firstApproved.get(c.id)! - c.created_at.getTime()) / 1000)
      )
    )
    .sort((a, b) => a - b)

  const escalatedIds = new Set<string>()
  for (const c of cases)
    if (c.status === "escalated" || c.escalation_reasons.length)
      escalatedIds.add(c.id)
  for (const e of events)
    if (e.type === "escalated") escalatedIds.add(e.case_id)

  let approved = 0
  let rejected = 0
  let pending = 0
  for (const m of messages) {
    if (m.direction === "outbound_approved") approved++
    else if (m.direction === "outbound_draft") {
      if (m.rejected_at) rejected++
      else pending++
    }
  }
  const decided = approved + rejected

  const groupLabel = empty
    ? { label: "unknown" as const, reason: "no_cases_in_window" }
    : { label: base, ...(baseReason ? { reason: baseReason } : {}) }

  return {
    window: { from: from.toISOString(), to: to.toISOString() },
    generated_at: input.now.toISOString(),
    cases_total: empty
      ? { value: 0, label: input.complete ? "actual" : "incomplete" }
      : withLabel(n, ""),
    volume_by_category: {
      rows: counts(cases.map((c) => c.category ?? UNCLASSIFIED)),
      ...groupLabel,
    },
    volume_by_language: {
      rows: counts(cases.map((c) => c.language)),
      ...groupLabel,
    },
    time_to_first_response: {
      definition: FIRST_RESPONSE_DEFINITION,
      responded_cases: durations.length,
      awaiting_cases: n - durations.length,
      median_seconds: empty
        ? none()
        : withLabel(
            durations.length ? percentile(durations, 50) : null,
            "no_approved_response"
          ),
      p90_seconds: empty
        ? none()
        : withLabel(
            durations.length ? percentile(durations, 90) : null,
            "no_approved_response"
          ),
    },
    escalation_rate_bp: {
      ...(empty
        ? none()
        : withLabel(divRoundHalfUp(escalatedIds.size * 10_000, n), "")),
      escalated_cases: escalatedIds.size,
    },
    draft_approval_rate_bp: {
      ...(empty
        ? none()
        : withLabel(
            decided ? divRoundHalfUp(approved * 10_000, decided) : null,
            "no_decided_draft"
          )),
      approved,
      rejected,
      pending,
    },
  }
}

// ----- reader (app container) ---------------------------------------------------

/** The support service methods the reader uses (public, store-scoped). */
export type SupportReader = {
  listCases(
    store_id: string,
    filter: Record<string, never>,
    page: { limit?: number; offset?: number }
  ): Promise<{ cases: AnalyticsCase[]; count: number }>
  getCase(
    store_id: string,
    case_id: string
  ): Promise<
    AnalyticsCase & {
      messages: AnalyticsMessage[]
      events: AnalyticsEvent[]
    }
  >
}

export const DEFAULT_MAX_CASES = 500

/**
 * Reads the store's cases created in the window (newest first, pages of
 * 100) with their messages and history, up to `maxCases`, then aggregates.
 * Stops paging once cases are older than the window.
 */
export async function loadSupportAnalytics(
  support: SupportReader,
  store_id: string,
  window: { from: Date; to: Date },
  opts: { maxCases?: number; now?: Date } = {}
): Promise<SupportAnalytics> {
  if (!(window.from.getTime() < window.to.getTime()))
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid_window")
  const max = Math.max(1, Math.trunc(opts.maxCases ?? DEFAULT_MAX_CASES))
  const picked: AnalyticsCase[] = []
  let complete = true
  let offset = 0
  outer: for (;;) {
    const { cases } = await support.listCases(
      store_id,
      {},
      { limit: 100, offset }
    )
    for (const c of cases) {
      const t = new Date(c.created_at).getTime()
      if (t >= window.to.getTime()) continue
      if (t < window.from.getTime()) break outer
      if (picked.length >= max) {
        complete = false
        break outer
      }
      picked.push(c)
    }
    if (cases.length < 100) break
    offset += 100
  }
  const messages: AnalyticsMessage[] = []
  const events: AnalyticsEvent[] = []
  const full: AnalyticsCase[] = []
  for (const c of picked) {
    const d = await support.getCase(store_id, c.id)
    full.push({
      id: d.id,
      language: d.language,
      category: d.category,
      status: d.status,
      escalation_reasons: d.escalation_reasons ?? [],
      created_at: new Date(d.created_at),
    })
    for (const m of d.messages)
      messages.push({
        case_id: d.id,
        direction: m.direction,
        approved_at: m.approved_at ? new Date(m.approved_at) : null,
        rejected_at: m.rejected_at ? new Date(m.rejected_at) : null,
      })
    for (const e of d.events) events.push({ case_id: d.id, type: e.type })
  }
  return computeSupportAnalytics({
    window,
    cases: full,
    messages,
    events,
    complete,
    now: opts.now ?? new Date(),
  })
}
