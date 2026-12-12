/**
 * B124-05: the owner overview at 10k orders a week, and its empty and error
 * states. The ports serve a 10k-order fixture the way Medusa does (newest
 * first, at most cap + 1 rows; a separate exact count read).
 */
import {
  ORDER_CAP,
  buildOverview,
  salesFrom,
  startOfDay,
  type OrderFact,
  type OverviewPorts,
  type OverviewStore,
} from "../build"

const NOW = new Date("2026-12-12T15:00:00.000Z")
const STORES: OverviewStore[] = ["nl", "de", "be"].map((m) => ({
  id: `st_${m}`,
  sales_channel_id: `sc_${m}`,
  market: m,
  currency: "eur",
}))

/** n orders spread evenly over the 7-day window up to NOW, 1000 minor each. */
function fixture(n: number): OrderFact[] {
  const from = startOfDay(NOW, "Europe/Amsterdam", 6).getTime()
  const span = NOW.getTime() - from
  return Array.from({ length: n }, (_, i) => ({
    created_at: new Date(NOW.getTime() - Math.floor((span * i) / n)),
    captured_minor: 1000,
  }))
}

function inWindow(rows: OrderFact[], from: Date, to: Date) {
  return rows.filter((o) => {
    const t = new Date(o.created_at).getTime()
    return t >= from.getTime() && t <= to.getTime()
  })
}

function ports(
  rows: OrderFact[],
  over: Partial<OverviewPorts> = {}
): OverviewPorts & { reads: { orders: number; counts: number } } {
  const reads = { orders: 0, counts: 0 }
  return {
    reads,
    now: () => NOW,
    listStores: async () => STORES,
    alerts: async () => [],
    pauses: async () => [],
    orders: async (_s, since, cap) => {
      reads.orders += 1
      return inWindow(rows, since, NOW)
        .sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        )
        .slice(0, cap + 1)
    },
    orderCount: async (_s, from, to) => {
      reads.counts += 1
      return inWindow(rows, from, to).length
    },
    openExceptions: async () => 0,
    pendingApprovals: async () => ({ pending: 0, capped: false }),
    supportEscalated: async () => 0,
    supportWindow: async () => ({ total: 0, escalated: 0 }),
    supplierFindings: async () => [],
    ...over,
  }
}

const sales = (o: Awaited<ReturnType<typeof buildOverview>>, i = 0) =>
  (o.stores[i].sales as any).value

describe("owner overview at 10k orders a week (B124-05)", () => {
  const rows = fixture(10_000)
  const today = inWindow(rows, startOfDay(NOW), NOW).length

  it("reads at most cap + 1 orders and takes exact counts from the count read", async () => {
    const p = ports(rows)
    const o = await buildOverview(p)
    for (let i = 0; i < STORES.length; i++) {
      const v = sales(o, i)
      expect(v.capped).toBe(true)
      expect(v.last_7_days).toMatchObject({
        orders: 10_000,
        orders_exact: true,
        complete: false,
      })
      // Amounts cover only the newest ORDER_CAP orders: a lower bound.
      expect(v.last_7_days.captured_minor).toBe(ORDER_CAP * 1000)
      expect(v.today).toMatchObject({ orders: today, orders_exact: true })
    }
    // One capped list and two count reads per store, no paging through 10k rows.
    expect(p.reads).toEqual({
      orders: STORES.length,
      counts: STORES.length * 2,
    })
  })

  it("a window fully inside the capped list is complete and needs no count read", async () => {
    // 100 orders today, 9,900 before today: today is exact from the list.
    const t0 = startOfDay(NOW).getTime()
    const mixed: OrderFact[] = [
      ...Array.from({ length: 100 }, (_, i) => ({
        created_at: new Date(t0 + 60_000 * (i + 1)),
        captured_minor: 250,
      })),
      ...fixture(20_000)
        .filter((o) => new Date(o.created_at).getTime() < t0)
        .slice(0, 9_900),
    ]
    const p = ports(mixed, { listStores: async () => [STORES[0]] })
    const v = sales(await buildOverview(p))
    expect(v.today).toEqual({
      orders: 100,
      captured_minor: 25_000,
      unreadable_orders: 0,
      complete: true,
      orders_exact: true,
    })
    expect(v.last_7_days).toMatchObject({ orders: 10_000, orders_exact: true })
    expect(p.reads.counts).toBe(1)
  })

  it("a failing count read keeps the lower bound and the tile", async () => {
    const p = ports(rows, {
      orderCount: async () => {
        throw new Error("db down")
      },
    })
    const v = sales(await buildOverview(p))
    expect(v.capped).toBe(true)
    expect(v.last_7_days).toMatchObject({
      orders: ORDER_CAP,
      orders_exact: false,
      complete: false,
    })
  })

  it("a count below the rows already read is not trusted", async () => {
    const p = ports(rows, { orderCount: async () => 3 })
    const v = sales(await buildOverview(p))
    expect(v.last_7_days.orders).toBe(ORDER_CAP)
    expect(v.last_7_days.orders_exact).toBe(false)
  })

  it("without a count port the old lower-bound behaviour stays", async () => {
    const p = ports(rows, { orderCount: undefined })
    const v = sales(await buildOverview(p))
    expect(v.last_7_days.orders).toBe(ORDER_CAP)
    expect(v.last_7_days.orders_exact).toBe(false)
  })

  it("salesFrom over 10k rows and the whole overview for 3 stores stay fast", async () => {
    let t = performance.now()
    salesFrom(rows, NOW)
    expect(performance.now() - t).toBeLessThan(500)
    t = performance.now()
    await buildOverview(ports(rows))
    // Pure work only (ports are in memory); generous for slow CI runners.
    expect(performance.now() - t).toBeLessThan(2000)
  })
})

describe("owner overview empty and error states (B124-05)", () => {
  it("no stores: an empty list, not unavailable", async () => {
    const o = await buildOverview(ports([], { listStores: async () => [] }))
    expect(o.stores_state).toBe("ok")
    expect(o.stores).toEqual([])
  })

  it("a store without orders shows exact zeros, complete and not capped", async () => {
    const p = ports([])
    const v = sales(await buildOverview(p))
    expect(v).toEqual({
      today: {
        orders: 0,
        captured_minor: 0,
        unreadable_orders: 0,
        complete: true,
        orders_exact: true,
      },
      last_7_days: {
        orders: 0,
        captured_minor: 0,
        unreadable_orders: 0,
        complete: true,
        orders_exact: true,
      },
      capped: false,
    })
    expect(p.reads.counts).toBe(0)
  })

  it("every read failing: every tile unavailable with a fixed reason, no 0s", async () => {
    const boom = async () => {
      throw new Error("secret detail jan@example.com")
    }
    const o = await buildOverview({
      ...ports([], { listStores: async () => [STORES[0]] }),
      alerts: boom,
      pauses: boom,
      orders: boom,
      orderCount: boom,
      openExceptions: boom,
      pendingApprovals: boom,
      supportEscalated: boom,
      supportWindow: boom,
      supplierFindings: boom,
    })
    const unavailable = { state: "unavailable", reason: "read_failed" }
    expect(o.alerts).toEqual(unavailable)
    expect(o.pauses).toEqual(unavailable)
    const s = o.stores[0]
    for (const k of [
      "sales",
      "exceptions",
      "approvals",
      "support",
      "supplier_stock",
    ] as const)
      expect(s[k]).toEqual(unavailable)
    expect(JSON.stringify(o)).not.toContain("example.com")
  })

  it("an unreadable store list gives stores_state unavailable", async () => {
    const o = await buildOverview(
      ports([], {
        listStores: async () => {
          throw new Error("x")
        },
      })
    )
    expect(o.stores_state).toBe("unavailable")
    expect(o.stores).toEqual([])
  })
})
