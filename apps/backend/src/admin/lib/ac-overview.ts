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

/** The answer of GET /admin/ac/overview (AG-015-41), as the page reads it. */
export type OvTile<T> =
  { state: "ok"; value: T } | { state: "unavailable"; reason: string }

export type OvSales = {
  orders: number
  captured_minor: number
  unreadable_orders: number
  /** B124-05: every order of the window was read (optional for older answers). */
  complete?: boolean
  /** B124-05: `orders` is exact even when the list was capped. */
  orders_exact?: boolean
}

/**
 * B124-05: the note under a capped sales tile. "counts" = order counts are
 * exact but amounts a lower bound; "all" = counts and amounts are lower bounds.
 */
export function salesCapNote(v: {
  capped: boolean
  today: OvSales
  last_7_days: OvSales
}): "counts" | "all" | undefined {
  if (!v.capped) return undefined
  const exact = (w: OvSales) => w.complete === true || w.orders_exact === true
  return exact(v.today) && exact(v.last_7_days) ? "counts" : "all"
}

export type OverviewAnswer = {
  generated_at: string
  stores_state: "ok" | "unavailable"
  alerts: OvTile<{ total: number; by_severity: Record<string, number> }>
  pauses: OvTile<{
    global_paused: boolean
    active: { scope: string; target: string | null }[]
  }>
  stores: {
    store_id: string
    market: string
    currency: string
    sales: OvTile<{
      today: OvSales
      last_7_days: OvSales
      capped: boolean
    }>
    exceptions: OvTile<Record<string, number>>
    approvals: OvTile<{ pending: number; capped: boolean }>
    support: OvTile<{
      escalated_now: number
      cases_7d: number
      escalated_7d: number
      auto_handled_7d: number
    }>
    supplier_stock: OvTile<{ stock_stale: number; cost_stale: number }>
  }[]
}

/** The value of a tile, or undefined when it is unavailable (never a made-up 0). */
export function tileValue<T>(t: OvTile<T> | undefined): T | undefined {
  return t && t.state === "ok" ? t.value : undefined
}

/** Does any tile of this store need a person? Unavailable tiles do not count as fine. */
export function storeNeedsAttention(s: OverviewAnswer["stores"][number]) {
  const ex = tileValue(s.exceptions)
  const ap = tileValue(s.approvals)
  const su = tileValue(s.support)
  return (
    (ex ? (ex.critical ?? 0) + (ex.high ?? 0) > 0 : false) ||
    (ap ? ap.pending > 0 : false) ||
    (su ? su.escalated_now > 0 : false)
  )
}
