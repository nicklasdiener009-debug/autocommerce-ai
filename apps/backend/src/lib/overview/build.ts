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
  /** false = a sales channel without a store_profile (L4). */
  configured?: boolean
}

/** One order as the captured-payments tile needs it. `captured_minor` null = unreadable. */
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
  /** Orders created at or after `since`, newest first, at most `cap + 1` rows. */
  orders(store: OverviewStore, since: Date, cap: number): Promise<OrderFact[]>
  /**
   * Exact number of orders created in [from, to] (B124-05). Only read when the
   * order list was capped, so the counts stay exact at high volume.
   */
  orderCount?(store: OverviewStore, from: Date, to: Date): Promise<number>
  /** Modules key exceptions and support by the sales channel id (H1). */
  openExceptions(store: OverviewStore, severity: string): Promise<number>
  /** Pending approvals (either store key); `capped` when the read hit its page size. */
  pendingApprovals(
    store: OverviewStore
  ): Promise<{ pending: number; capped: boolean }>
  supportEscalated(store: OverviewStore): Promise<number>
  /** Cases created in the window and how many of them were escalated (counts only). */
  supportWindow(
    store: OverviewStore,
    from: Date,
    to: Date
  ): Promise<{ total: number; escalated: number }>
  /** Monitoring findings by code for the store (stock and cost freshness). */
  supplierFindings(
    store: OverviewStore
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

/** Both first markets (NL, DE) share this wall clock (L3). */
export const OVERVIEW_TZ = "Europe/Amsterdam"

const partsIn = (d: Date, tz: string) => {
  const o: Record<string, number> = {}
  for (const p of new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(d))
    if (p.type !== "literal") o[p.type] = Number(p.value)
  return o
}

/** Offset (ms) of `tz` from UTC at instant `d`. */
const offsetMs = (d: Date, tz: string) => {
  const p = partsIn(d, tz)
  return (
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    Math.floor(d.getTime() / 1000) * 1000
  )
}

/** Instant of local midnight (in `tz`) that starts the local day of `d`; `back` local days earlier. */
export function startOfDay(d: Date, tz = OVERVIEW_TZ, back = 0): Date {
  const p = partsIn(d, tz)
  const wall = Date.UTC(p.year, p.month - 1, p.day - back)
  // Offset can differ at the target midnight (DST), so settle in two steps.
  let t = wall - offsetMs(new Date(wall), tz)
  t = wall - offsetMs(new Date(t), tz)
  return new Date(t)
}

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
  /** Gross captured payments of the window; refunds are not netted (L2). */
  captured_minor: number
  /** Orders whose captured amount could not be read (not in captured_minor). */
  unreadable_orders: number
  /**
   * B124-05: true when every order of the window was read, so `orders` and
   * `captured_minor` are exact. false on a capped list: `captured_minor` is a
   * lower bound, and `orders` is exact only when `orders_exact` is true.
   */
  complete: boolean
  orders_exact: boolean
}

/**
 * Pure: today and last 7 days (incl. today), store wall clock (Europe/Amsterdam).
 * `oldestOmitted` is the created_at of the first order NOT in `orders` (the
 * extra row of a capped read, newest first): a window that starts after it
 * was read completely (B124-05). Undefined = the list is complete.
 */
export function salesFrom(
  orders: readonly OrderFact[],
  now: Date,
  oldestOmitted?: Date | string
) {
  const today0 = startOfDay(now).getTime()
  const week0 = startOfDay(now, OVERVIEW_TZ, 6).getTime()
  const omitted =
    oldestOmitted === undefined ? undefined : new Date(oldestOmitted).getTime()
  const win = (from: number): SalesWindow => {
    // An unreadable omitted date proves nothing: treat the window as partial.
    const complete =
      omitted === undefined || (Number.isFinite(omitted) && omitted < from)
    const w: SalesWindow = {
      orders: 0,
      captured_minor: 0,
      unreadable_orders: 0,
      complete,
      orders_exact: complete,
    }
    for (const o of orders) {
      const t = new Date(o.created_at).getTime()
      if (!Number.isFinite(t) || t < from || t > now.getTime()) continue
      w.orders += 1
      if (o.captured_minor === null) w.unreadable_orders += 1
      else w.captured_minor += o.captured_minor
    }
    return w
  }
  return { today: win(today0), last_7_days: win(week0) }
}

export async function buildOverview(ports: OverviewPorts) {
  const now = ports.now()
  const week0 = startOfDay(now, OVERVIEW_TZ, 6)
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
    storeRows.map(async (s) => {
      const [sales, exceptions, approvals, support, supplier_stock] =
        await Promise.all([
          tile(async () => {
            const rows = await ports.orders(s, week0, ORDER_CAP)
            const capped = rows.length > ORDER_CAP
            const sales = salesFrom(
              rows.slice(0, ORDER_CAP),
              now,
              capped ? rows[ORDER_CAP].created_at : undefined
            )
            // B124-05: at high volume the counts come from a count read; the
            // amounts stay a lower bound (the page says so). A failed count
            // keeps the lower bound rather than failing the tile.
            if (capped && ports.orderCount) {
              const windows = [
                [sales.today, startOfDay(now)],
                [sales.last_7_days, week0],
              ] as const
              for (const [w, from] of windows) {
                if (w.complete) continue
                try {
                  const n = await ports.orderCount(s, from, now)
                  if (Number.isSafeInteger(n) && n >= w.orders) {
                    w.orders = n
                    w.orders_exact = true
                  }
                } catch {
                  // keep the lower bound
                }
              }
            }
            // A capped list undercounts; the page must say so, not show it as exact.
            return { ...sales, capped }
          }),
          tile(async () => {
            const counts = await Promise.all(
              EXCEPTION_SEVERITY_LIST.map(
                async (sev) =>
                  [sev, await ports.openExceptions(s, sev)] as const
              )
            )
            return Object.fromEntries(counts) as Record<string, number>
          }),
          tile(() => ports.pendingApprovals(s)),
          tile(async () => {
            const [escalated_now, w] = await Promise.all([
              ports.supportEscalated(s),
              ports.supportWindow(s, week0, now),
            ])
            return {
              escalated_now,
              window_days: SUPPORT_WINDOW_DAYS,
              cases_7d: w.total,
              escalated_7d: w.escalated,
              auto_handled_7d: Math.max(w.total - w.escalated, 0),
            }
          }),
          s.configured === false
            ? ({
                state: "unavailable",
                reason: "store_unconfigured",
              } as Tile<never>)
            : tile(async () => {
                const f = (await ports.supplierFindings(s)).filter(
                  (x) => x.code === "stock_stale" || x.code === "cost_stale"
                )
                return {
                  stock_stale: f.filter((x) => x.code === "stock_stale").length,
                  cost_stale: f.filter((x) => x.code === "cost_stale").length,
                }
              }),
        ])
      return {
        store_id: s.id,
        market: s.market,
        currency: s.currency,
        configured: s.configured !== false,
        sales,
        exceptions,
        approvals,
        support,
        supplier_stock,
      }
    })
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
