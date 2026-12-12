import type { AuditRow } from "../../modules/governance/service"

/**
 * Audit feed assembly (AG-015-33). Governance rows come from the governance
 * service; ledger, publication and store-switch rows are read through their
 * own modules' services by the caller and mapped here. Pure functions only.
 */

export type AuditFilter = {
  actor_id?: string
  actor_type?: string
  action?: string
  from?: Date
  to?: Date
}

type Ledger = {
  id: string
  order_id: string | null
  kind: string
  status: string
  recorded_at: Date | string
  recorded_by: string
  store_id: string
}
type Pub = {
  id: string
  kind: string
  status: string
  product_id: string
  actor_type: string
  actor_id: string
  created_at: string
  finished_at: string | null
  store_id: string
}
type Store = {
  id: string
  publication_enabled: boolean
  publication_enabled_by: string | null
  publication_enabled_at: string | null
}

/** Only ids, kinds and codes; no amounts, no before/intended/after. */
export const ledgerRow = (e: Ledger): AuditRow => ({
  id: e.id,
  source: "ledger",
  event: `ledger.${e.kind}`,
  action: e.kind,
  at: new Date(e.recorded_at),
  store_id: e.store_id,
  // The ledger stores only `recorded_by`, not an actor type.
  actor_type: "unknown",
  actor_id: e.recorded_by,
  resource: e.order_id
    ? { type: "order", id: e.order_id }
    : { type: "financial_entry", id: e.id },
  reason_code: e.status,
  detail: null,
})

export const publicationRow = (e: Pub): AuditRow => ({
  id: e.id,
  source: "store",
  event: `publication.${e.kind}.${e.status}`,
  action: `publication.${e.kind}`,
  at: new Date(e.finished_at ?? e.created_at),
  store_id: e.store_id,
  actor_type: e.actor_type as "admin" | "system",
  actor_id: e.actor_id,
  resource: { type: "product", id: e.product_id },
  reason_code: e.status,
  detail: null,
})

/** Latest switch only: the profile keeps no history of earlier switches. */
export const switchRow = (s: Store): AuditRow | null =>
  s.publication_enabled_at && s.publication_enabled_by
    ? {
        id: `${s.id}:publication_switch`,
        source: "store",
        event: `store.publication_${s.publication_enabled ? "enabled" : "disabled"}`,
        action: "store.publication_switch",
        at: new Date(s.publication_enabled_at),
        store_id: s.id,
        actor_type: "admin",
        actor_id: s.publication_enabled_by,
        resource: { type: "store_profile", id: s.id },
        reason_code: null,
        detail: null,
      }
    : null

export const matches = (r: AuditRow, f: AuditFilter): boolean =>
  (!f.actor_id || r.actor_id === f.actor_id) &&
  (!f.actor_type || r.actor_type === f.actor_type) &&
  (!f.action || r.action === f.action || r.event === f.action) &&
  (!f.from || r.at >= f.from) &&
  (!f.to || r.at <= f.to)

/** Newest first, ties by id descending, then the requested page. */
export function mergePage(
  lists: AuditRow[][],
  offset: number,
  limit: number
): AuditRow[] {
  return lists
    .flat()
    .sort(
      (a, b) =>
        b.at.getTime() - a.at.getTime() ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    )
    .slice(offset, offset + limit)
}

/**
 * Pages through a service list until `need` matching rows are found, the
 * source ends, or `scanCap` rows were read (filters that do not push down).
 */
export async function collect<T>(
  fetchPage: (offset: number) => Promise<T[]>,
  pageSize: number,
  map: (t: T) => AuditRow | null,
  f: AuditFilter,
  need: number,
  scanCap = 2000
): Promise<AuditRow[]> {
  const out: AuditRow[] = []
  for (let o = 0; o < scanCap && out.length < need; o += pageSize) {
    const rows = await fetchPage(o)
    for (const r of rows) {
      const m = map(r)
      if (m && matches(m, f)) out.push(m)
    }
    if (rows.length < pageSize) break
  }
  return out
}
