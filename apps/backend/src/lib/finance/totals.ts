import { sumMinor } from "../ops/money"
import {
  ENTRY_KINDS,
  ENTRY_STATUSES,
  type BaseKind,
  type EntryStatus,
  type LedgerEntry,
} from "./types"

export type KindTotals = Record<BaseKind, number> & { net: number }

/** Ledger view of one order in one currency; statuses are never mixed. */
export type OrderTotals = {
  order_id: string | null
  currency: string
  estimated: KindTotals
  pending: KindTotals
  confirmed: KindTotals
  /** Corrections whose target is not in the given entries (should be 0). */
  unresolved_corrections: number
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
 * confirmed kept apart. Pure; amounts are summed with integer arithmetic.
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
      unresolved_corrections: sumMinor(g.parts.get("unresolved") ?? []),
    }
    for (const status of ENTRY_STATUSES) {
      for (const kind of BASE_KINDS) {
        t[status][kind] = sumMinor(g.parts.get(`${status}:${kind}`) ?? [])
      }
      t[status].net = sumMinor(BASE_KINDS.map((k) => t[status][k]))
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
