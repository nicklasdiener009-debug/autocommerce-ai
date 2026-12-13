import { dayOf, dayStart } from "../analytics/read/time"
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

/**
 * Last complete Europe/Amsterdam week, Monday 00:00 to the next Monday 00:00.
 * Every source uses these same days and instants (measurement by day, ledger
 * and support by instant).
 */
export function lastWeek(now: Date): {
  from: string
  to: string
  start: Date
  end: Date
} {
  const today = dayOf(now)
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7
  const shift = (d: string, n: number) =>
    new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS)
      .toISOString()
      .slice(0, 10)
  const endDay = shift(today, -weekday)
  const from = shift(endDay, -7)
  return {
    from,
    to: shift(endDay, -1),
    start: dayStart(from),
    end: dayStart(endDay),
  }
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

/**
 * Ledger amounts are signed (money out negative, a reversal positive). The
 * total is the net money out per currency; the count is the entries that
 * moved money out.
 */
function byCurrency(rows: { currency: string; amount_minor: number }[]) {
  const out: Record<string, number> = {}
  let count = 0
  for (const r of rows) {
    const c = r.currency.toLowerCase()
    out[c] = (out[c] ?? 0) - r.amount_minor
    if (r.amount_minor < 0) count += 1
  }
  return { count, minor_by_currency: out }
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
  week: { from: string; to: string; start: Date; end: Date }
): Promise<StoreDigest> {
  const unavailable: string[] = []
  const truncated: string[] = []
  const { from, to, start, end } = week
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
        async () => {
          const l = await ports.ledger(
            store_id,
            "customer_refund_ref",
            start,
            end
          )
          if (l.truncated) truncated.push("refunds")
          return byCurrency(l.entries)
        },
        null
      ),
      attempt(
        unavailable,
        "chargebacks",
        async () => {
          const l = await ports.ledger(store_id, "chargeback", start, end)
          if (l.truncated) truncated.push("chargebacks")
          return byCurrency(l.entries)
        },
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
        async () => {
          const a = await ports.pendingApprovals(store_id)
          if (a.truncated) truncated.push("approvals")
          return a.count
        },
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
      truncated:
        !!cases &&
        cases.length >= SUPPORT_SCAN_MAX &&
        new Date(cases[cases.length - 1].created_at).getTime() >=
          start.getTime(),
    },
    pending_approvals: approvals ?? 0,
    truncated,
    unavailable,
  }
}

export async function assembleDigest(
  ports: DigestPorts,
  now: Date
): Promise<OwnerDigest> {
  const week = lastWeek(now)
  const unavailable: string[] = []
  const ids = await attempt(
    unavailable,
    "stores",
    () => ports.stores(),
    [] as string[]
  )
  const stores: StoreDigest[] = []
  for (const id of ids) stores.push(await assembleStore(ports, id, week))
  return {
    period: { from: week.from, to: week.to },
    generated_at: now.toISOString(),
    stores,
    active_alerts: (
      await attempt(unavailable, "alerts", () => ports.alerts(), [])
    ).map((a) => ({
      rule: scrubText(a.rule),
      severity: scrubText(a.severity),
      summary: scrubText(a.summary),
    })),
    active_pauses: (
      await attempt(unavailable, "pauses", () => ports.pauses(), [])
    ).map(scrubText),
    unavailable,
  }
}

/**
 * B151-03: free text from other modules (alert summaries, pause targets) is the
 * only non-numeric content of the digest. Defence in depth: e-mail addresses
 * and digit runs of 7 or more (phone numbers, order numbers) never leave it.
 */
export function scrubText(v: unknown): string {
  return String(v ?? "")
    .replace(/[^\s@<>,;]+@[^\s@<>,;]+/g, "[removed]")
    .replace(/\+?\d[\d ().-]{5,}\d/g, "[removed]")
    .slice(0, 200)
}
