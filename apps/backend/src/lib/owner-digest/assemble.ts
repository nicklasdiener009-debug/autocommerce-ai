import {
  SUPPORT_SCAN_MAX,
  type DigestMarket,
  type DigestPorts,
  type OwnerDigest,
  type StoreDigest,
  type SupportCaseLite,
} from "./types"

/**
 * Pure assembly over ports. Every source fails on its own: a failing read
 * lands in `unavailable` and its figure is reported as unknown, never zero.
 */
const DAY_MS = 24 * 60 * 60 * 1000

const day = (d: Date) => d.toISOString().slice(0, 10)

/** Last complete Monday-to-Sunday week (UTC days) before `now`. */
export function lastWeek(now: Date): { start: Date; end: Date } {
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  )
  const weekday = (new Date(today).getUTCDay() + 6) % 7
  const end = today - weekday * DAY_MS
  return { start: new Date(end - 7 * DAY_MS), end: new Date(end) }
}

function sumBigint(values: (string | null)[]): string | null {
  let any = false
  let t = 0n
  for (const v of values) {
    if (v === null) continue
    if (!/^-?\d+$/.test(v)) throw new Error("bad_amount")
    any = true
    t += BigInt(v)
  }
  return any ? t.toString() : null
}

function byCurrency(rows: { currency: string; amount_minor: number }[]) {
  const out: Record<string, number> = {}
  for (const r of rows) {
    const c = r.currency.toLowerCase()
    out[c] = (out[c] ?? 0) + Math.abs(r.amount_minor)
  }
  return { count: rows.length, minor_by_currency: out }
}

export function classifyCases(
  cases: SupportCaseLite[],
  start: Date,
  end: Date
) {
  let escalated = 0
  let auto = 0
  let open = 0
  for (const c of cases) {
    const at = new Date(c.created_at).getTime()
    if (at < start.getTime() || at >= end.getTime()) continue
    const reasons = Array.isArray(c.escalation_reasons)
      ? c.escalation_reasons.length
      : 0
    if (c.status === "escalated" || reasons > 0) escalated += 1
    else if (c.status === "resolved" || c.status === "closed") auto += 1
    else open += 1
  }
  return { escalated, auto_handled: auto, open }
}

async function attempt<T>(
  unavailable: string[],
  name: string,
  fn: () => Promise<T>,
  fallback: T
): Promise<T> {
  try {
    return await fn()
  } catch {
    unavailable.push(name)
    return fallback
  }
}

export async function assembleStore(
  ports: DigestPorts,
  store_id: string,
  start: Date,
  end: Date
): Promise<StoreDigest> {
  const unavailable: string[] = []
  const from = day(start)
  const to = day(new Date(end.getTime() - DAY_MS))
  const markets: DigestMarket[] = []
  for (const market of ports.markets(store_id)) {
    const m = await attempt(
      unavailable,
      `measurement.${market}`,
      () => ports.measurement(store_id, market, from, to),
      null
    )
    if (!m) continue
    try {
      markets.push({
        market,
        revenue_minor: sumBigint(m.products.map((p) => p.revenue)) ?? "0",
        contribution_minor: sumBigint(
          m.products.map((p) => p.contribution_complete_lines)
        ),
        complete_lines: m.products.reduce((a, p) => a + p.complete_lines, 0),
        total_lines: m.products.reduce((a, p) => a + p.total_lines, 0),
        paid_orders: m.products.reduce((a, p) => a + p.paid_orders, 0),
        test_data: m.test_data,
      })
    } catch {
      unavailable.push(`measurement.${market}`)
    }
  }
  const [refunds, chargebacks, exceptions, cases, approvals] =
    await Promise.all([
      attempt(
        unavailable,
        "refunds",
        async () =>
          byCurrency(
            await ports.ledger(store_id, "customer_refund_ref", start, end)
          ),
        null
      ),
      attempt(
        unavailable,
        "chargebacks",
        async () =>
          byCurrency(await ports.ledger(store_id, "chargeback", start, end)),
        null
      ),
      attempt(
        unavailable,
        "exceptions",
        () => ports.exceptions(store_id),
        null
      ),
      attempt(
        unavailable,
        "support",
        () => ports.cases(store_id, start, SUPPORT_SCAN_MAX),
        null
      ),
      attempt(
        unavailable,
        "approvals",
        () => ports.pendingApprovals(store_id),
        null
      ),
    ])
  const empty = { count: 0, minor_by_currency: {} }
  return {
    store_id,
    markets,
    refunds: refunds ?? empty,
    chargebacks: chargebacks ?? empty,
    exceptions: exceptions ?? { open: 0, high_open: 0 },
    support: {
      ...(cases
        ? classifyCases(cases, start, end)
        : { escalated: 0, auto_handled: 0, open: 0 }),
      truncated: (cases?.length ?? 0) >= SUPPORT_SCAN_MAX,
    },
    pending_approvals: approvals ?? 0,
    unavailable,
  }
}

export async function assembleDigest(
  ports: DigestPorts,
  now: Date
): Promise<OwnerDigest> {
  const { start, end } = lastWeek(now)
  const unavailable: string[] = []
  const ids = await attempt(
    unavailable,
    "stores",
    () => ports.stores(),
    [] as string[]
  )
  const stores: StoreDigest[] = []
  for (const id of ids) stores.push(await assembleStore(ports, id, start, end))
  return {
    period: { from: day(start), to: day(new Date(end.getTime() - DAY_MS)) },
    generated_at: now.toISOString(),
    stores,
    active_alerts: await attempt(
      unavailable,
      "alerts",
      () => ports.alerts(),
      []
    ),
    active_pauses: await attempt(
      unavailable,
      "pauses",
      () => ports.pauses(),
      []
    ),
    unavailable,
  }
}
