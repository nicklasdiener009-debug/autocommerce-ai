/**
 * Pure summaries for the overview page. Inputs are the JSON answers of the
 * wave 1 list routes; nothing is computed that the backend did not report.
 */

export type BudgetLike = {
  id: string
  category: string
  mode: "real" | "simulation"
  store_id: string | null
  currency: string
  limit_minor: number | null
  spent_minor: number
}

export type BudgetState = "no_limit" | "within" | "at_limit" | "over"

/** Integer comparison only; a missing limit is shown as such, never as 0. */
export function budgetState(
  b: Pick<BudgetLike, "limit_minor" | "spent_minor">
): BudgetState {
  if (b.limit_minor === null || b.limit_minor === undefined) return "no_limit"
  if (b.spent_minor > b.limit_minor) return "over"
  if (b.spent_minor === b.limit_minor) return "at_limit"
  return "within"
}

/** Remaining minor units (negative when over); null without a limit. */
export function budgetRemaining(
  b: Pick<BudgetLike, "limit_minor" | "spent_minor">
): number | null {
  if (b.limit_minor === null || b.limit_minor === undefined) return null
  return b.limit_minor - b.spent_minor
}

export type ExceptionLike = { severity: string; status: string }

export function countBy<T>(
  rows: readonly T[],
  key: (r: T) => string
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const r of rows) {
    const k = key(r)
    out[k] = (out[k] ?? 0) + 1
  }
  return out
}

export type PauseLike = {
  scope: string
  target: string | null
  active: boolean
}

/** Is this exact scope (and target) paused now? */
export function isPaused(
  current: readonly PauseLike[],
  scope: string,
  target: string | null = null
): boolean {
  return current.some(
    (p) =>
      p.active && p.scope === scope && (p.target ?? null) === (target ?? null)
  )
}

/** Does any active pause stop everything (global)? */
export function globalPaused(current: readonly PauseLike[]): boolean {
  return isPaused(current, "global")
}

/** "100+" when a list hit its page size, so a capped count is never shown as exact. */
export function cappedCount(
  rows: readonly unknown[] | undefined,
  pageSize: number
): string {
  if (!rows) return "—"
  return rows.length >= pageSize ? `${pageSize}+` : String(rows.length)
}

/** Supplier order states that need a person (4.4). */
export const SUPPLIER_ATTENTION = [
  "submission_uncertain",
  "manual_intervention",
  "blocked_by_policy",
  "awaiting_approval",
] as const

/** Draft messages in a case that wait for an admin decision (5.4). */
export function pendingDrafts<
  M extends { direction: string; rejected_at?: unknown; approved_at?: unknown },
>(messages: readonly M[]): M[] {
  return messages.filter(
    (m) => m.direction === "outbound_draft" && !m.rejected_at && !m.approved_at
  )
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * Date inputs (YYYY-MM-DD, UTC days) to the ISO range the finance routes
 * take: from = start of the first day, to = start of the day after the last
 * day, so the last day is included. Undefined when a value is missing or
 * the range is empty.
 */
export function dayRange(
  fromDay: string,
  toDay: string
): { from: string; to: string } | undefined {
  if (!DAY.test(fromDay) || !DAY.test(toDay)) return undefined
  const from = Date.parse(`${fromDay}T00:00:00.000Z`)
  const toStart = Date.parse(`${toDay}T00:00:00.000Z`)
  if (!Number.isFinite(from) || !Number.isFinite(toStart)) return undefined
  const to = toStart + 86_400_000
  if (from >= to) return undefined
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() }
}

export type RunView = {
  run: {
    id: string
    rule_version?: string
    summary?: Record<string, unknown>
    started_at?: string
    finished_at?: string
  }
  discrepancies: {
    id: string
    order_id?: string | null
    code: string
    expected_minor?: number | null
    actual_minor?: number | null
    currency?: string
  }[]
}

/**
 * One shape for both answers: POST /finance/reconciliations gives
 * `{run, discrepancies, exceptions}`, GET /finance/reconciliations/:id gives
 * `{run: {..., discrepancies}}`.
 */
export function normalizeRun(data: unknown): RunView | undefined {
  if (!data || typeof data !== "object") return undefined
  const d = data as { run?: unknown; discrepancies?: unknown }
  if (!d.run || typeof d.run !== "object") return undefined
  const run = d.run as RunView["run"] & { discrepancies?: unknown }
  if (typeof run.id !== "string") return undefined
  const list = Array.isArray(d.discrepancies)
    ? d.discrepancies
    : Array.isArray(run.discrepancies)
      ? run.discrepancies
      : []
  const { discrepancies: _ignored, ...rest } = run
  void _ignored
  return { run: rest, discrepancies: list as RunView["discrepancies"] }
}
