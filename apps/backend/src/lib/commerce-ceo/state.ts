import { z } from "@medusajs/framework/zod"
import {
  METRICS,
  METRIC_KEYS,
  OBJECTIVE_KEY,
  STATE_SOURCES,
  type BusinessState,
  type MetricKey,
  type MetricValue,
  type ObjectiveTarget,
  type SourceSnapshot,
  type StateSource,
} from "./types"

/**
 * Business state read model (6.8): pure assembly of what the source readers
 * in the app container returned. A source that failed or is not installed is
 * `unavailable` with a reason and no metrics; it is never reported as zero.
 */
export type SourceRead =
  | {
      ok: true
      observed_at: string
      metrics: Partial<Record<MetricKey, number>>
    }
  | { ok: false; reason: string }

export function buildState(
  store_id: string,
  generated_at: Date,
  reads: Partial<Record<StateSource, SourceRead>>
): BusinessState {
  const sources: SourceSnapshot[] = STATE_SOURCES.map((source) => {
    const r = reads[source]
    if (!r) {
      return unavailable(source, "source_not_read")
    }
    if (!r.ok) return unavailable(source, r.reason)
    const metrics: Partial<Record<MetricKey, MetricValue>> = {}
    for (const [key, value] of Object.entries(r.metrics)) {
      if (
        !(METRIC_KEYS as readonly string[]).includes(key) ||
        METRICS[key as MetricKey].source !== source
      ) {
        continue
      }
      if (!Number.isSafeInteger(value) || (value as number) < 0) {
        return unavailable(source, "invalid_metric")
      }
      metrics[key as MetricKey] = { value: value as number, label: "actual" }
    }
    return {
      source,
      status: "available" as const,
      observed_at: r.observed_at,
      label: "actual" as const,
      metrics,
    }
  })
  return { store_id, generated_at: generated_at.toISOString(), sources }
}

function unavailable(source: StateSource, reason: string): SourceSnapshot {
  return {
    source,
    status: "unavailable",
    observed_at: null,
    label: "unknown",
    reason: /^[a-z][a-z0-9_]{0,63}$/.test(reason) ? reason : "source_error",
    metrics: {},
  }
}

export type MetricReading =
  | {
      available: true
      value: number
      label: MetricValue["label"]
      observed_at: string
    }
  | { available: false; reason: string }

/** One metric from the state, or why it is unknown. */
export function readMetric(
  state: BusinessState,
  metric: MetricKey
): MetricReading {
  const src = state.sources.find((s) => s.source === METRICS[metric].source)
  if (!src || src.status !== "available" || !src.observed_at) {
    return { available: false, reason: src?.reason ?? "source_not_read" }
  }
  const m = src.metrics[metric]
  if (!m) return { available: false, reason: "metric_missing" }
  return {
    available: true,
    value: m.value,
    label: m.label,
    observed_at: src.observed_at,
  }
}

// ----- objectives -------------------------------------------------------------

export const objectiveTarget = z.strictObject({
  metric: z.enum(METRIC_KEYS as [MetricKey, ...MetricKey[]]),
  op: z.enum(["max", "min"]),
  value: z.number().int().min(0).max(1_000_000_000),
})

export const objectiveInput = z
  .strictObject({
    key: z.string().regex(OBJECTIVE_KEY),
    targets: z.array(objectiveTarget).min(1).max(20),
    note_code: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .optional(),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>()
    for (const t of v.targets) {
      if (seen.has(t.metric)) {
        ctx.addIssue({
          code: "custom",
          path: ["targets"],
          message: `metric ${t.metric} appears twice`,
        })
      }
      seen.add(t.metric)
    }
  })
export type ObjectiveInput = z.infer<typeof objectiveInput>

/**
 * Targets used when a store has no active objective. Recorded on decisions
 * as objective version `default-v1`, so a reader can tell them apart.
 */
export const DEFAULT_OBJECTIVE_VERSION = "default-v1"
export const DEFAULT_TARGETS: readonly ObjectiveTarget[] = Object.freeze([
  { metric: "supplier_orders.attention_count", op: "max", value: 0 },
  { metric: "supplier_orders.awaiting_approval_count", op: "max", value: 5 },
  { metric: "exceptions.open_count", op: "max", value: 10 },
  { metric: "exceptions.high_open_count", op: "max", value: 0 },
  { metric: "ledger.pending_entries_7d", op: "max", value: 50 },
  { metric: "support.open_cases", op: "max", value: 25 },
  { metric: "support.escalated_cases", op: "max", value: 3 },
] as ObjectiveTarget[])

/** True when the value meets the target. */
export function meetsTarget(t: ObjectiveTarget, value: number): boolean {
  return t.op === "max" ? value <= t.value : value >= t.value
}

/** Combined objective in force: each active objective's targets (later key wins per metric). */
export function mergeTargets(
  objectives: readonly {
    key: string
    version: number
    targets: readonly ObjectiveTarget[]
  }[]
): {
  targets: Map<MetricKey, ObjectiveTarget & { objective_version: string }>
} {
  const targets = new Map<
    MetricKey,
    ObjectiveTarget & { objective_version: string }
  >()
  if (objectives.length === 0) {
    for (const t of DEFAULT_TARGETS) {
      targets.set(t.metric, {
        ...t,
        objective_version: DEFAULT_OBJECTIVE_VERSION,
      })
    }
    return { targets }
  }
  const sorted = [...objectives].sort((a, b) => a.key.localeCompare(b.key))
  for (const o of sorted) {
    for (const t of o.targets) {
      targets.set(t.metric, {
        ...t,
        objective_version: `${o.key}@v${o.version}`,
      })
    }
  }
  return { targets }
}
