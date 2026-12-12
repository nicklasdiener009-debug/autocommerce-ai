import { bigSum, toSafe } from "./bigsum"
import {
  ENTRY_KINDS,
  ENTRY_STATUSES,
  type BaseKind,
  type EntryStatus,
  type LedgerEntry,
} from "./types"

/** A total, or null when it is outside the safe integer range (see `overflow`). */
export type KindTotals = Record<BaseKind, number | null> & {
  net: number | null
}

/** Ledger view of one order in one currency; statuses are never mixed. */
export type OrderTotals = {
  order_id: string | null
  currency: string
  estimated: KindTotals
  pending: KindTotals
  confirmed: KindTotals
  /** Corrections whose target is not in the given entries (should be 0). */
  unresolved_corrections: number | null
  /** True when any total of this group is outside the safe range (shown as null). */
  overflow: boolean
}

const BASE_KINDS = ENTRY_KINDS.filter((k) => k !== "correction") as BaseKind[]

const empty = (): KindTotals =>
  Object.fromEntries([...BASE_KINDS, "net"].map((k) => [k, 0])) as KindTotals

/**
 * The kind and status an entry counts as: its own, or for a correction the
 * corrected entry's (so a correction nets out where its target counts).
 * `null` when the target is unknown.
 */
export function countedAs(
  entry: LedgerEntry,
  byId: ReadonlyMap<string, LedgerEntry>
): { kind: BaseKind; status: EntryStatus } | null {
  if (entry.kind !== "correction")
    return { kind: entry.kind, status: entry.status }
  const target = entry.corrects_entry_id
    ? byId.get(entry.corrects_entry_id)
    : undefined
  if (!target || target.kind === "correction") return null
  return { kind: target.kind, status: target.status }
}

/**
 * Totals per (order, currency) over the given entries, estimated, pending and
 * confirmed kept apart. Pure; amounts are summed as BigInt, so a listing
 * never fails on stored data: a total outside the safe range is null and the
 * group says `overflow: true`.
 * Sorted by order id (null first), then currency.
 */
export function orderTotals(entries: readonly LedgerEntry[]): OrderTotals[] {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const groups = new Map<
    string,
    { order_id: string | null; currency: string; parts: Map<string, number[]> }
  >()
  for (const e of entries) {
    const key = `${e.order_id ?? ""}\u0000${e.currency}`
    let g = groups.get(key)
    if (!g) {
      g = { order_id: e.order_id, currency: e.currency, parts: new Map() }
      groups.set(key, g)
    }
    const as = countedAs(e, byId)
    const bucket = as ? `${as.status}:${as.kind}` : "unresolved"
    const list = g.parts.get(bucket) ?? []
    list.push(e.amount_minor)
    g.parts.set(bucket, list)
  }
  const out: OrderTotals[] = []
  for (const g of groups.values()) {
    const t: OrderTotals = {
      order_id: g.order_id,
      currency: g.currency,
      estimated: empty(),
      pending: empty(),
      confirmed: empty(),
      unresolved_corrections: null,
      overflow: false,
    }
    const safe = (b: bigint) => {
      const n = toSafe(b)
      if (n === null) t.overflow = true
      return n
    }
    t.unresolved_corrections = safe(bigSum(g.parts.get("unresolved") ?? []))
    for (const status of ENTRY_STATUSES) {
      const sums = BASE_KINDS.map((kind) =>
        bigSum(g.parts.get(`${status}:${kind}`) ?? [])
      )
      BASE_KINDS.forEach((kind, i) => {
        t[status][kind] = safe(sums[i])
      })
      t[status].net = safe(bigSum(sums))
    }
    out.push(t)
  }
  return out.sort((a, b) =>
    (a.order_id ?? "") < (b.order_id ?? "")
      ? -1
      : (a.order_id ?? "") > (b.order_id ?? "")
        ? 1
        : a.currency < b.currency
          ? -1
          : a.currency > b.currency
            ? 1
            : 0
  )
}
