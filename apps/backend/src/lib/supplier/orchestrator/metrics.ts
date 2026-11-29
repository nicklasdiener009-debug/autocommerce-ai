import type { SupplierId, SyncDomain } from "../contract"
import type { StoredRun, SyncEvent } from "./store"

/**
 * Supplier reliability metrics (supplier-pipeline.md section 12), computed
 * only from stored runs and events over a window. No invented scores: with
 * no runs in the window every metric is `null` ("no data").
 */

export const DEFAULT_METRICS_WINDOW_DAYS = 30
const MISSING_FIELD_CODES = ["missing_required", "missing_base_locale"]

export type ReliabilityMetrics = {
  supplier_id: SupplierId
  window_days: number
  from: string
  to: string
  runs: number
  success_rate: number | null
  partial_rate: number | null
  failure_rate: number | null
  mean_duration_ms: number | null
  last_success_at: string | null
  last_attempt_at: string | null
  /** Minutes since the last successful run, per domain (null: never). */
  feed_freshness_minutes: Record<SyncDomain, number | null> | null
  invalid_rate: number | null
  missing_field_rate: number | null
  stock_update_success_rate: number | null
  cost_update_success_rate: number | null
  auth_failures: number | null
  rate_limit_failures: number | null
  timeouts: number | null
  unavailable: number | null
  invalid_responses: number | null
  stale_feeds: number | null
}

const ratio = (n: number, d: number) =>
  d > 0 ? Math.round((n / d) * 10000) / 10000 : null

export function computeMetrics(input: {
  supplier_id: SupplierId
  runs: StoredRun[]
  events: SyncEvent[]
  now: Date
  window_days?: number
  /** Last success per domain from the registry (may predate the window). */
  last_successful_sync_at?: Partial<Record<SyncDomain, string>>
}): ReliabilityMetrics {
  const days = input.window_days ?? DEFAULT_METRICS_WINDOW_DAYS
  const from = new Date(input.now.getTime() - days * 86400000)
  const inWindow = (t: string) =>
    new Date(t) >= from && new Date(t) <= input.now
  const runs = input.runs.filter(
    (r) =>
      inWindow(r.started_at) && r.status !== "running" && r.status !== "queued"
  )
  const events = input.events.filter((e) => inWindow(e.occurred_at))
  const base = {
    supplier_id: input.supplier_id,
    window_days: days,
    from: from.toISOString(),
    to: input.now.toISOString(),
    runs: runs.length,
  }
  if (!runs.length) {
    return {
      ...base,
      success_rate: null,
      partial_rate: null,
      failure_rate: null,
      mean_duration_ms: null,
      last_success_at: null,
      last_attempt_at: null,
      feed_freshness_minutes: null,
      invalid_rate: null,
      missing_field_rate: null,
      stock_update_success_rate: null,
      cost_update_success_rate: null,
      auth_failures: null,
      rate_limit_failures: null,
      timeouts: null,
      unavailable: null,
      invalid_responses: null,
      stale_feeds: null,
    }
  }
  const by = (s: string) => runs.filter((r) => r.status === s).length
  const durations = runs
    .filter((r) => r.finished_at)
    .map(
      (r) =>
        new Date(r.finished_at!).getTime() - new Date(r.started_at).getTime()
    )
  const newest = (xs: StoredRun[]) =>
    xs.reduce<string | null>(
      (m, r) => (!m || r.started_at > m ? r.started_at : m),
      null
    )
  const fetched = runs.reduce((n, r) => n + (r.counts?.fetched ?? 0), 0)
  const quarantined = runs.reduce((n, r) => n + (r.counts?.quarantined ?? 0), 0)
  const missing = runs.reduce(
    (n, r) =>
      n +
      MISSING_FIELD_CODES.reduce((m, c) => m + (r.error_summary?.[c] ?? 0), 0),
    0
  )
  const domainRate = (d: SyncDomain) => {
    const xs = runs.filter(
      (r) => r.domain === d && r.kind !== "validation_only"
    )
    return ratio(xs.filter((r) => r.status === "succeeded").length, xs.length)
  }
  const freshness = {} as Record<SyncDomain, number | null>
  for (const d of ["catalogue", "stock", "cost"] as SyncDomain[]) {
    const inRuns = newest(
      runs.filter(
        (r) =>
          r.domain === d &&
          r.status === "succeeded" &&
          r.kind !== "validation_only"
      )
    )
    const reg = input.last_successful_sync_at?.[d] ?? null
    const last = [inRuns, reg].filter(Boolean).sort().pop() ?? null
    freshness[d] = last
      ? Math.floor((input.now.getTime() - new Date(last).getTime()) / 60000)
      : null
  }
  const count = (t: SyncEvent["type"]) =>
    events.filter((e) => e.type === t).length
  return {
    ...base,
    success_rate: ratio(by("succeeded"), runs.length),
    partial_rate: ratio(by("partial"), runs.length),
    failure_rate: ratio(by("failed") + by("cancelled"), runs.length),
    mean_duration_ms: durations.length
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : null,
    last_success_at: newest(runs.filter((r) => r.status === "succeeded")),
    last_attempt_at: newest(runs),
    feed_freshness_minutes: freshness,
    invalid_rate: ratio(quarantined, fetched),
    missing_field_rate: ratio(missing, fetched),
    stock_update_success_rate: domainRate("stock"),
    cost_update_success_rate: domainRate("cost"),
    auth_failures: count("auth_failed"),
    rate_limit_failures: count("rate_limited"),
    timeouts: count("timeout"),
    unavailable: count("unavailable"),
    invalid_responses: count("invalid_response"),
    stale_feeds: count("stale_feed"),
  }
}

export async function supplierMetrics(
  deps: { store: import("./store").SyncStore; now(): Date },
  supplier: {
    id: SupplierId
    last_successful_sync_at?: Partial<Record<SyncDomain, string>>
  },
  windowDays = DEFAULT_METRICS_WINDOW_DAYS
): Promise<ReliabilityMetrics> {
  const now = deps.now()
  const since = new Date(now.getTime() - windowDays * 86400000)
  const [runs, events] = await Promise.all([
    deps.store.listRuns({ supplier_id: supplier.id, since }, 10000),
    deps.store.listEvents(supplier.id, since),
  ])
  return computeMetrics({
    supplier_id: supplier.id,
    runs,
    events,
    now,
    window_days: windowDays,
    last_successful_sync_at: supplier.last_successful_sync_at,
  })
}
