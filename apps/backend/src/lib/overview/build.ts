/**
 * Owner overview (AG-015-41): one read-only aggregate over the existing
 * admin reads, per store. Pure: every read is a port, so the rules are unit
 * tested without Medusa. Each tile is read on its own and fails closed to
 * `{ state: "unavailable" }`; one broken read never fails the answer, and a
 * missing number is never shown as 0. No text, address, email or order id
 * leaves this module: counts and minor-unit sums only.
 */

export type Tile<T> =
  { state: "ok"; value: T } | { state: "unavailable"; reason: string }

export type OverviewStore = {
  id: string
  sales_channel_id: string
  market: string
  currency: string
}

/** One order as the revenue tile needs it. `captured_minor` null = unreadable. */
export type OrderFact = {
  created_at: Date | string
  captured_minor: number | null
}

export type OverviewPorts = {
  now(): Date
  listStores(): Promise<OverviewStore[]>
  /** Active alerts (global, not per store). */
  alerts(): Promise<{ rule: string; severity: string; key: string }[]>
  /** Current pause state per scope (global). */
  pauses(): Promise<{ scope: string; target: string | null; active: boolean }[]>
  /** Orders created at or after `since`, at most `cap + 1` rows. */
  orders(store: OverviewStore, since: Date, cap: number): Promise<OrderFact[]>
  openExceptions(storeId: string, severity: string): Promise<number>
  pendingApprovals(storeId: string): Promise<number>
  supportEscalated(storeId: string): Promise<number>
  /** Cases created in the window and how many of them were escalated. */
  supportWindow(
    storeId: string,
    from: Date,
    to: Date
  ): Promise<{ total: number; escalated: number }>
  /** Monitoring findings by code for the store (stock and cost freshness). */
  supplierFindings(
    storeId: string
  ): Promise<{ code: string; severity: string }[]>
}

export const ORDER_CAP = 500
export const EXCEPTION_SEVERITY_LIST = [
  "critical",
  "high",
  "medium",
  "low",
] as const
export const SUPPORT_WINDOW_DAYS = 7

const DAY = 86_400_000

/** UTC start of the day of `d`. */
export const startOfDay = (d: Date) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))

export async function tile<T>(read: () => Promise<T>): Promise<Tile<T>> {
  try {
    return { state: "ok", value: await read() }
  } catch {
    // Reason is a fixed code: error text could carry ids or personal data.
    return { state: "unavailable", reason: "read_failed" }
  }
}

export type SalesWindow = {
  orders: number
  revenue_minor: number
  /** Orders whose captured amount could not be read (not in revenue_minor). */
  unreadable_orders: number
}

/** Pure: today (UTC) and last 7 days (incl. today) from one order list. */
export function salesFrom(orders: readonly OrderFact[], now: Date) {
  const today0 = startOfDay(now).getTime()
  const week0 = today0 - 6 * DAY
  const win = (from: number): SalesWindow => {
    const w: SalesWindow = { orders: 0, revenue_minor: 0, unreadable_orders: 0 }
    for (const o of orders) {
      const t = new Date(o.created_at).getTime()
      if (!Number.isFinite(t) || t < from || t > now.getTime()) continue
      w.orders += 1
      if (o.captured_minor === null) w.unreadable_orders += 1
      else w.revenue_minor += o.captured_minor
    }
    return w
  }
  return { today: win(today0), last_7_days: win(week0) }
}

export async function buildOverview(ports: OverviewPorts) {
  const now = ports.now()
  const week0 = new Date(startOfDay(now).getTime() - 6 * DAY)
  const [alerts, pauses, stores] = await Promise.all([
    tile(async () => {
      const rows = await ports.alerts()
      const bySeverity: Record<string, number> = {}
      for (const a of rows)
        bySeverity[a.severity] = (bySeverity[a.severity] ?? 0) + 1
      return { total: rows.length, by_severity: bySeverity }
    }),
    tile(async () => {
      const rows = (await ports.pauses()).filter((p) => p.active)
      return {
        global_paused: rows.some((p) => p.scope === "global" && !p.target),
        active: rows.map((p) => ({ scope: p.scope, target: p.target ?? null })),
      }
    }),
    tile(() => ports.listStores()),
  ])
  const storeRows = stores.state === "ok" ? stores.value : []
  const perStore = await Promise.all(
    storeRows.map(async (s) => ({
      store_id: s.id,
      market: s.market,
      currency: s.currency,
      sales: await tile(async () => {
        const rows = await ports.orders(s, week0, ORDER_CAP)
        const capped = rows.length > ORDER_CAP
        return {
          ...salesFrom(rows.slice(0, ORDER_CAP), now),
          // A capped list undercounts; the page must say so, not show it as exact.
          capped,
        }
      }),
      exceptions: await tile(async () => {
        const counts = await Promise.all(
          EXCEPTION_SEVERITY_LIST.map(
            async (sev) => [sev, await ports.openExceptions(s.id, sev)] as const
          )
        )
        return Object.fromEntries(counts) as Record<string, number>
      }),
      approvals: await tile(async () => ({
        pending: await ports.pendingApprovals(s.id),
      })),
      support: await tile(async () => {
        const [escalated_now, w] = await Promise.all([
          ports.supportEscalated(s.id),
          ports.supportWindow(s.id, week0, now),
        ])
        return {
          escalated_now,
          window_days: SUPPORT_WINDOW_DAYS,
          cases_7d: w.total,
          escalated_7d: w.escalated,
          auto_handled_7d: Math.max(w.total - w.escalated, 0),
        }
      }),
      supplier_stock: await tile(async () => {
        const f = (await ports.supplierFindings(s.id)).filter(
          (x) => x.code === "stock_stale" || x.code === "cost_stale"
        )
        return {
          stock_stale: f.filter((x) => x.code === "stock_stale").length,
          cost_stale: f.filter((x) => x.code === "cost_stale").length,
        }
      }),
    }))
  )
  return {
    generated_at: now.toISOString(),
    stores_state: stores.state === "ok" ? "ok" : "unavailable",
    alerts,
    pauses,
    stores: perStore,
  }
}

export type Overview = Awaited<ReturnType<typeof buildOverview>>
