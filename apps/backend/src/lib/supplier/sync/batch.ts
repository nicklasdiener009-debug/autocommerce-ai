import type { ApplyResult, OrderingMode, SafeLogger } from "../contract"
import {
  compareKeys,
  orderKey,
  stableText,
  type OrderKey,
  type RunOrderContext,
} from "./ordering"
import type { OfferCommit, OfferStore } from "./ports"

/**
 * Helpers shared by the stock and cost services: per-variant selection of
 * the newest observation in a batch (so the final state never depends on
 * feed order), and commits that isolate a failing item.
 */

export type Candidate<T> = {
  index: number
  obs: T
  key: OrderKey
  /** Canonical text of the values the domain stores (tie-breaker). */
  payload: string
}

export type Selection<T> = {
  winner: Candidate<T>
  /** Same key and same values as the winner. */
  duplicates: Candidate<T>[]
  /** Older, or same key with other values (deterministically lost). */
  superseded: Candidate<T>[]
}

/** Newest key wins; equal keys are broken by the payload text (largest wins). */
export function selectNewest<T>(cands: Candidate<T>[]): Selection<T> {
  const sorted = [...cands].sort((a, b) => {
    const c = compareKeys(b.key, a.key)
    if (c !== 0) return c
    return a.payload === b.payload
      ? a.index - b.index
      : a.payload < b.payload
        ? 1
        : -1
  })
  const [winner, ...rest] = sorted
  const duplicates: Candidate<T>[] = []
  const superseded: Candidate<T>[] = []
  for (const c of rest) {
    if (compareKeys(c.key, winner.key) === 0 && c.payload === winner.payload) {
      duplicates.push(c)
    } else {
      superseded.push(c)
    }
  }
  return { winner, duplicates, superseded }
}

export function groupBy<T>(
  items: T[],
  key: (t: T) => string
): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const t of items) {
    const k = key(t)
    const list = m.get(k)
    if (list) list.push(t)
    else m.set(k, [t])
  }
  return m
}

export function keyFor(
  mode: OrderingMode,
  obs: {
    source_sequence?: string
    source_updated_at?: string
    observed_at: string
  },
  run: Omit<RunOrderContext, "observed_at">
) {
  return orderKey(mode, obs, { ...run, observed_at: obs.observed_at })
}

export const EMPTY_COMMIT = (): OfferCommit => ({
  offers: [],
  history: [],
  alerts_create: [],
  alerts_update: [],
})

/**
 * Commits all items in one transaction; if that fails, commits each item on
 * its own so one bad row cannot block the others. Returns the indexes of
 * items that could not be written.
 */
export async function commitIsolated(
  store: OfferStore,
  items: OfferCommit[],
  logger?: SafeLogger
): Promise<Set<number>> {
  const failed = new Set<number>()
  const nonEmpty = items.filter(
    (c) =>
      c.offers.length ||
      c.history.length ||
      c.alerts_create.length ||
      c.alerts_update.length
  )
  if (!nonEmpty.length) return failed
  try {
    await store.commit(merge(nonEmpty))
    return failed
  } catch {
    logger?.warn("supplier_offer_batch_commit_failed", {
      items: nonEmpty.length,
    })
  }
  for (let i = 0; i < items.length; i++) {
    const c = items[i]
    if (!(
      c.offers.length ||
      c.history.length ||
      c.alerts_create.length ||
      c.alerts_update.length
    )) {
      continue
    }
    try {
      await store.commit(c)
    } catch {
      failed.add(i)
    }
  }
  return failed
}

function merge(items: OfferCommit[]): OfferCommit {
  const out = EMPTY_COMMIT()
  for (const c of items) {
    out.offers.push(...c.offers)
    out.history.push(...c.history)
    out.alerts_create.push(...c.alerts_create)
    out.alerts_update.push(...c.alerts_update)
  }
  return out
}

export function payloadText(value: unknown): string {
  return stableText(value)
}

export function setResult(
  results: ApplyResult[],
  index: number,
  external_variant_id: string,
  outcome: ApplyResult["outcome"],
  code?: string
) {
  results[index] = code
    ? { external_variant_id, outcome, code }
    : { external_variant_id, outcome }
}
