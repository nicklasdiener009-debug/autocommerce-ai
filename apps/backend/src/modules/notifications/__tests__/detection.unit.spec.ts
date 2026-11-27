import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { AC_NOTIFICATIONS_MODULE } from ".."
import {
  DETECTION_MAX_LOOKUPS,
  detectUnreconciledPayments,
  recheckAfterSeconds,
} from "../detection"

/**
 * Detection fairness (security review S3-06, code review AG7-03) with an
 * in-memory Medusa query and store. Real Stripe is replaced by a lookup
 * function; checkoutOutcome is the real one.
 */

const T0 = Date.UTC(2026, 10, 27, 12, 0, 0)
const MIN = 60_000

type Ps = { id: string; created: number; paid?: boolean }

function cs(ps: Ps, paidAtMs: number) {
  return {
    id: `cs_${ps.id}`,
    object: "checkout.session",
    livemode: false,
    currency: "eur",
    mode: "payment",
    amount_total: 1000,
    metadata: { session_id: ps.id, amount_cents: "1000" },
    status: ps.paid ? "complete" : "open",
    payment_status: ps.paid ? "paid" : "unpaid",
    created: Math.floor(paidAtMs / 1000),
    payment_intent: ps.paid
      ? {
          id: "pi_1",
          status: "succeeded",
          created: Math.floor(paidAtMs / 1000),
        }
      : null,
  }
}

function world(sessions: Ps[]) {
  const checks = new Map<string, any>()
  const looked: string[] = []
  const alerts: string[] = []
  const query = {
    graph: async (c: any) => {
      switch (c.entity) {
        case "payment_session": {
          const sorted = [...sessions].sort((a, b) => a.created - b.created)
          const { skip = 0, take = 500 } = c.pagination ?? {}
          return {
            data: sorted.slice(skip, skip + take).map((p) => ({
              id: p.id,
              created_at: new Date(p.created),
              payment_collection_id: `pc_${p.id}`,
              data: { checkout_session_id: `cs_${p.id}`, amount_cents: 1000 },
              payment: null,
            })),
          }
        }
        case "cart_payment_collection":
          return {
            data: c.filters.payment_collection_id.map((pc: string) => ({
              payment_collection_id: pc,
              cart_id: `cart_${pc}`,
            })),
          }
        case "order_cart":
          return { data: [] }
        default:
          throw new Error(c.entity)
      }
    },
  }
  const store = {
    listNotificationDispatches: async () =>
      alerts.map((id) => ({ subject_id: id })),
    listPaymentChecks: async ({ id }: { id: string[] }) =>
      id.filter((i) => checks.has(i)).map((i) => checks.get(i)),
    recordPaymentCheck: async (
      id: string,
      outcome: string,
      final: boolean,
      at: Date
    ) => {
      const prev = checks.get(id)
      checks.set(id, {
        id,
        outcome,
        final,
        checked_at: at,
        checks: (prev?.checks ?? 0) + 1,
      })
    },
  }
  const logger = { info() {}, warn() {}, error() {} }
  const container = {
    resolve: (k: string) =>
      k === ContainerRegistrationKeys.QUERY
        ? query
        : k === AC_NOTIFICATIONS_MODULE
          ? store
          : logger,
  } as any
  const byCs = new Map(sessions.map((p) => [`cs_${p.id}`, p]))
  const lookup = async (csId: string) => {
    looked.push(csId)
    const p = byCs.get(csId)!
    return cs(p, p.created + MIN)
  }
  let busyAlerts = 0
  const alert = async (_c: unknown, id: string) => {
    if (busyAlerts > 0) {
      busyAlerts -= 1
      return "busy" // e.g. ensureDispatch failed on a DB blip
    }
    if (alerts.includes(id)) {
      return "duplicate"
    }
    alerts.push(id)
    return "sent"
  }
  const run = (now: number) =>
    detectUnreconciledPayments(container, now, lookup, alert)
  const failNextAlerts = (n: number) => {
    busyAlerts = n
  }
  return { run, looked, alerts, checks, failNextAlerts }
}

describe("unreconciled detection fairness", () => {
  beforeEach(() => {
    process.env.PAYMENT_UNRECONCILED_MINUTES = "10"
  })

  it("a paid session behind a flood of open ones is found within a few runs", async () => {
    // 200 open sessions created first (oldest), then one paid session.
    const flood: Ps[] = Array.from({ length: 200 }, (_, i) => ({
      id: `payses_flood${String(i).padStart(4, "0")}`,
      created: T0 + i * 1000,
    }))
    const paid: Ps = { id: "payses_paid", created: T0 + 300_000, paid: true }
    const w = world([...flood, paid])
    let now = T0 + 30 * MIN
    let runs = 0
    while (!w.alerts.includes(paid.id) && runs < 10) {
      await w.run(now)
      now += 5 * MIN
      runs += 1
    }
    expect(w.alerts).toEqual([paid.id])
    // 200 never-checked flood sessions take 4 runs of 50; the paid one is next.
    expect(runs).toBe(5)
    // Never-checked sessions go before re-checks: the first 200 lookups are
    // 200 different flood sessions, then the paid one leads run 5.
    expect(new Set(w.looked.slice(0, 200)).size).toBe(200)
    expect(w.looked[200]).toBe("cs_payses_paid")
  })

  it("never looks up more than the per-run budget, oldest first", async () => {
    const sessions: Ps[] = Array.from({ length: 80 }, (_, i) => ({
      id: `payses_s${String(i).padStart(3, "0")}`,
      created: T0 + i * 1000,
    }))
    const w = world(sessions)
    await w.run(T0 + 30 * MIN)
    expect(w.looked).toHaveLength(DETECTION_MAX_LOOKUPS)
    expect(w.looked[0]).toBe("cs_payses_s000")
    expect(w.looked[DETECTION_MAX_LOOKUPS - 1]).toBe("cs_payses_s049")
  })

  it("remembers results: final sessions are never looked up again, open ones after backoff", async () => {
    const paid: Ps = { id: "payses_paid", created: T0, paid: true }
    const open: Ps = { id: "payses_open", created: T0 + 1000 }
    const w = world([paid, open])
    const now = T0 + 30 * MIN
    expect(await w.run(now)).toEqual([paid.id])
    expect(w.checks.get(paid.id)).toMatchObject({
      final: true,
      outcome: "captured",
    })
    expect(w.checks.get(open.id)).toMatchObject({
      final: false,
      outcome: "pending",
    })
    w.looked.length = 0
    await w.run(now + MIN)
    expect(w.looked).toEqual([]) // open one not due yet, paid one final
    await w.run(now + recheckAfterSeconds(1) * 1000)
    expect(w.looked).toEqual(["cs_payses_open"])
    expect(w.alerts).toEqual([paid.id])
  })

  it("a capture within the threshold is not alerted yet, but is re-checked", async () => {
    const paid: Ps = { id: "payses_paid", created: T0, paid: true }
    const w = world([paid])
    expect(await w.run(T0 + 3 * MIN)).toEqual([]) // paid at T0+1min, 2 min ago
    expect(w.checks.get(paid.id)).toMatchObject({ final: false })
    expect(
      await w.run(T0 + 3 * MIN + recheckAfterSeconds(1) * 1000 + 5 * MIN)
    ).toEqual([paid.id])
  })

  it("re-check backoff grows to hourly", () => {
    expect([1, 2, 3, 4, 5, 9].map(recheckAfterSeconds)).toEqual([
      300, 600, 1200, 2400, 3600, 3600,
    ])
  })

  it("a busy alert does not mark the capture final; the next due run alerts (AG7-12)", async () => {
    const paid: Ps = { id: "payses_paid", created: T0, paid: true }
    const w = world([paid])
    w.failNextAlerts(1)
    const now = T0 + 30 * MIN
    expect(await w.run(now)).toEqual([])
    expect(w.alerts).toEqual([])
    expect(w.checks.get(paid.id)).toMatchObject({
      final: false,
      outcome: "captured",
    })
    expect(await w.run(now + recheckAfterSeconds(1) * 1000)).toEqual([paid.id])
    expect(w.checks.get(paid.id)).toMatchObject({
      final: true,
      outcome: "captured",
    })
    w.looked.length = 0
    expect(await w.run(now + 120 * MIN)).toEqual([])
    expect(w.looked).toEqual([])
  })
})
