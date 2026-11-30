import type { OrderingMode } from "../contract"

/**
 * Update ordering for stock and cost observations (supplier-pipeline.md
 * section 8, "Ordering"). Pure functions, no I/O.
 *
 * An observation carries an ordering key chosen by the supplier's
 * `MappingConfig.ordering`:
 * - `source_sequence`: the supplier's own sequence (required);
 * - `source_timestamp`: the supplier's `source_updated_at` (required);
 * - `feed_timestamp`: the feed's generation time (required, per run);
 * - `arrival` (weakest, documented fallback): the run start time.
 * The configured mode is a requirement, not a hint: an observation without
 * the key of its mode is rejected (`ordering_key_missing`), so a value is
 * never applied without the evidence the supplier promised.
 */

export type OrderKey =
  { kind: "sequence"; sequence: string } | { kind: "time"; at: string }

/** What is stored on the offer to compare the next observation against. */
export type StoredOrder = {
  sequence: string | null
  at: string | null
}

export type OrderInput = {
  source_sequence?: string
  source_updated_at?: string
}

export type RunOrderContext = {
  /** Supplier-declared generation time of the feed (`Page.feed_generated_at`). */
  feed_generated_at?: string
  /** Run start time, used by `arrival`; falls back to `observed_at`. */
  run_started_at?: string
  observed_at: string
  now: Date
}

/** Supplier timestamps further ahead than this are rejected (clock errors). */
export const MAX_FUTURE_SKEW_MS = 60 * 60 * 1000

const SEQUENCE = /^[A-Za-z0-9._:-]{1,64}$/
const DIGITS = /^[0-9]+$/

export type KeyResult =
  | { ok: true; key: OrderKey }
  | {
      ok: false
      code:
        | "ordering_key_missing"
        | "invalid_sequence"
        | "invalid_timestamp"
        | "timestamp_in_future"
    }

/** Parses an ISO 8601 date-time; returns the normalised ISO string or null. */
export function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 40) {
    return null
  }
  // Date and time with an explicit zone; no bare dates or local times.
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/.test(
      value
    )
  ) {
    return null
  }
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

function timeKey(value: string | undefined, now: Date): KeyResult {
  if (value === undefined || value === "") {
    return { ok: false, code: "ordering_key_missing" }
  }
  const iso = isoOrNull(value)
  if (!iso) {
    return { ok: false, code: "invalid_timestamp" }
  }
  if (Date.parse(iso) > now.getTime() + MAX_FUTURE_SKEW_MS) {
    // A far-future timestamp would block every later update forever.
    return { ok: false, code: "timestamp_in_future" }
  }
  return { ok: true, key: { kind: "time", at: iso } }
}

export function orderKey(
  mode: OrderingMode,
  obs: OrderInput,
  run: RunOrderContext
): KeyResult {
  switch (mode) {
    case "source_sequence": {
      const s = obs.source_sequence
      if (s === undefined || s === "") {
        return { ok: false, code: "ordering_key_missing" }
      }
      if (!SEQUENCE.test(s)) {
        return { ok: false, code: "invalid_sequence" }
      }
      return { ok: true, key: { kind: "sequence", sequence: s } }
    }
    case "source_timestamp":
      return timeKey(obs.source_updated_at, run.now)
    case "feed_timestamp":
      return timeKey(run.feed_generated_at, run.now)
    case "arrival":
      return timeKey(run.run_started_at ?? run.observed_at, run.now)
  }
}

/** Sequences: numeric when both are digit strings, else code-point order. */
export function compareSequences(a: string, b: string): number {
  if (DIGITS.test(a) && DIGITS.test(b)) {
    const x = BigInt(a)
    const y = BigInt(b)
    return x === y ? 0 : x < y ? -1 : 1
  }
  return a === b ? 0 : a < b ? -1 : 1
}

export function compareKeys(a: OrderKey, b: OrderKey): number {
  if (a.kind === "sequence" && b.kind === "sequence") {
    return compareSequences(a.sequence, b.sequence)
  }
  if (a.kind === "time" && b.kind === "time") {
    const x = Date.parse(a.at)
    const y = Date.parse(b.at)
    return x === y ? 0 : x < y ? -1 : 1
  }
  // Different kinds only meet in one batch if a mapper mixed them; order
  // sequences after times so the result is still deterministic.
  return a.kind === "time" ? -1 : 1
}

export function storedKey(
  mode: OrderingMode,
  stored: StoredOrder
): OrderKey | null {
  if (mode === "source_sequence") {
    return stored.sequence
      ? { kind: "sequence", sequence: stored.sequence }
      : null
  }
  return stored.at ? { kind: "time", at: stored.at } : null
}

export type Freshness = "newer" | "equal" | "older"

/**
 * Compares an incoming key with the stored one. Nothing stored (first
 * observation, or the operator changed the supplier's ordering mode) counts
 * as newer: there is no evidence to protect.
 */
export function freshness(
  mode: OrderingMode,
  incoming: OrderKey,
  stored: StoredOrder
): Freshness {
  const s = storedKey(mode, stored)
  if (!s || s.kind !== incoming.kind) {
    return "newer"
  }
  const c = compareKeys(incoming, s)
  return c > 0 ? "newer" : c === 0 ? "equal" : "older"
}

/** The stored representation of a key. */
export function toStored(key: OrderKey): StoredOrder {
  return key.kind === "sequence"
    ? { sequence: key.sequence, at: null }
    : { sequence: null, at: key.at }
}

/** Deterministic text form of a payload, for tie-breaking equal keys. */
export function stableText(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined"
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableText).join(",")}]`
  }
  const o = value as Record<string, unknown>
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableText(o[k])}`)
    .join(",")}}`
}
