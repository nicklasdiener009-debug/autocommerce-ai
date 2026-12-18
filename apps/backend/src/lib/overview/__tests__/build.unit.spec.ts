import {
  ORDER_CAP,
  startOfDay,
  buildOverview,
  salesFrom,
  tile,
  type OverviewPorts,
} from "../build"
import { capturedMinor } from "../medusa"

const NOW = new Date("2026-12-12T15:00:00.000Z")
const store = {
  id: "st_1",
  sales_channel_id: "sc_1",
  market: "nl",
  currency: "eur",
}

function ports(over: Partial<OverviewPorts> = {}): OverviewPorts {
  return {
    now: () => NOW,
    listStores: async () => [store],
    alerts: async () => [
      { rule: "job_failures", severity: "SEV2", key: "a" },
      { rule: "backend_down", severity: "SEV1", key: "b" },
      { rule: "job_failures", severity: "SEV2", key: "c" },
    ],
    pauses: async () => [
      { scope: "global", target: null, active: false },
      { scope: "marketing", target: "st_1", active: true },
    ],
    orders: async () => [
      { created_at: "2026-12-12T10:00:00.000Z", captured_minor: 1000 },
      { created_at: "2026-12-10T10:00:00.000Z", captured_minor: 2500 },
      { created_at: "2026-12-05T10:00:00.000Z", captured_minor: 9999 },
      { created_at: "2026-12-12T11:00:00.000Z", captured_minor: null },
    ],
    openExceptions: async (_s, sev) =>
      ({ critical: 1, high: 2, medium: 0, low: 4 })[sev]!,
    pendingApprovals: async () => ({ pending: 3, capped: false }),
    supportEscalated: async () => 2,
    supportWindow: async () => ({ total: 10, escalated: 4 }),
    supplierFindings: async () => [
      { code: "stock_stale", severity: "high" },
      { code: "stock_stale", severity: "high" },
      { code: "cost_stale", severity: "medium" },
      { code: "store_price_missing", severity: "high" },
    ],
    ...over,
  }
}

describe("salesFrom", () => {
  it("splits today and the last 7 days (UTC), sums minor units, counts unreadable", () => {
    const o = ports().orders
    return o(store, NOW, 1).then((rows) => {
      const s = salesFrom(rows, NOW)
      expect(s.today).toEqual({
        orders: 2,
        captured_minor: 1000,
        unreadable_orders: 1,
        complete: true,
        orders_exact: true,
      })
      expect(s.last_7_days).toEqual({
        orders: 3,
        captured_minor: 3500,
        unreadable_orders: 1,
        complete: true,
        orders_exact: true,
      })
    })
  })
  it("ignores future and invalid dates", () => {
    const s = salesFrom(
      [
        { created_at: "2027-01-01T00:00:00Z", captured_minor: 5 },
        { created_at: "nope", captured_minor: 5 },
      ],
      NOW
    )
    expect(s.last_7_days.orders).toBe(0)
  })
})

describe("buildOverview", () => {
  it("aggregates every tile per store", async () => {
    const o = await buildOverview(ports())
    expect(o.generated_at).toBe(NOW.toISOString())
    expect(o.alerts).toEqual({
      state: "ok",
      value: { total: 3, by_severity: { SEV1: 1, SEV2: 2 } },
    })
    expect(o.pauses).toEqual({
      state: "ok",
      value: {
        global_paused: false,
        active: [{ scope: "marketing", target: "st_1" }],
      },
    })
    const s = o.stores[0]
    expect(s.store_id).toBe("st_1")
    expect(s.sales).toMatchObject({ state: "ok", value: { capped: false } })
    expect(s.exceptions).toEqual({
      state: "ok",
      value: { critical: 1, high: 2, medium: 0, low: 4 },
    })
    expect(s.approvals).toEqual({
      state: "ok",
      value: { pending: 3, capped: false },
    })
    expect(s.support).toEqual({
      state: "ok",
      value: {
        escalated_now: 2,
        window_days: 7,
        cases_7d: 10,
        escalated_7d: 4,
        auto_handled_7d: 6,
      },
    })
    expect(s.supplier_stock).toEqual({
      state: "ok",
      value: { stock_stale: 2, cost_stale: 1 },
    })
  })

  it("fails closed per tile: a throwing read is unavailable, others stay", async () => {
    const o = await buildOverview(
      ports({
        alerts: async () => {
          throw new Error("secret detail user@example.com")
        },
        pendingApprovals: async () => {
          throw new Error("db down")
        },
        supportWindow: async () => {
          throw new Error("x")
        },
      })
    )
    expect(o.alerts).toEqual({ state: "unavailable", reason: "read_failed" })
    expect(JSON.stringify(o)).not.toContain("secret")
    expect(o.stores[0].approvals.state).toBe("unavailable")
    expect(o.stores[0].support.state).toBe("unavailable")
    expect(o.stores[0].exceptions.state).toBe("ok")
    expect(o.pauses.state).toBe("ok")
  })

  it("an unreadable store list gives no stores and says so", async () => {
    const o = await buildOverview(
      ports({
        listStores: async () => {
          throw new Error("x")
        },
      })
    )
    expect(o.stores_state).toBe("unavailable")
    expect(o.stores).toEqual([])
  })

  it("flags a capped order list instead of showing it as exact", async () => {
    const many = Array.from({ length: ORDER_CAP + 1 }, () => ({
      created_at: "2026-12-12T10:00:00.000Z",
      captured_minor: 1,
    }))
    const o = await buildOverview(ports({ orders: async () => many }))
    const v = (o.stores[0].sales as any).value
    expect(v.capped).toBe(true)
    expect(v.today.orders).toBe(ORDER_CAP)
  })

  it("reports a global pause", async () => {
    const o = await buildOverview(
      ports({
        pauses: async () => [{ scope: "global", target: null, active: true }],
      })
    )
    expect((o.pauses as any).value.global_paused).toBe(true)
  })
})

describe("tile / capturedMinor", () => {
  it("tile wraps success and failure", async () => {
    expect(await tile(async () => 1)).toEqual({ state: "ok", value: 1 })
    expect((await tile(async () => Promise.reject(new Error("e")))).state).toBe(
      "unavailable"
    )
  })
  it("sums captures exactly and is null when any amount is unreadable", () => {
    const o = (amounts: unknown[]) => ({
      created_at: "x",
      currency_code: "eur",
      payment_collections: [
        { payments: [{ captures: amounts.map((amount) => ({ amount })) }] },
      ],
    })
    expect(capturedMinor(o([10.5, "2.25"]), "EUR")).toBe(1275)
    expect(capturedMinor(o([1.005]), "eur")).toBeNull()
    expect(
      capturedMinor({ created_at: "x", currency_code: "eur" }, "eur")
    ).toBe(0)
    expect(
      capturedMinor(
        {
          created_at: "x",
          payment_collections: [{ payments: [{ captures: [{ amount: 1 }] }] }],
        },
        "eur"
      )
    ).toBeNull()
  })
  it("M3: another currency is unreadable, never added into the store currency", () => {
    const usd = {
      created_at: "x",
      currency_code: "usd",
      payment_collections: [{ payments: [{ captures: [{ amount: 5 }] }] }],
    }
    expect(capturedMinor(usd, "eur")).toBeNull()
    expect(capturedMinor(usd, "USD")).toBe(500)
  })
})

describe("startOfDay (L3, Europe/Amsterdam)", () => {
  it("winter: local midnight is 23:00Z the day before", () => {
    expect(startOfDay(new Date("2026-12-12T15:00:00Z")).toISOString()).toBe(
      "2026-12-11T23:00:00.000Z"
    )
    // 23:30Z on the 12th is already the 13th in Amsterdam.
    expect(startOfDay(new Date("2026-12-12T23:30:00Z")).toISOString()).toBe(
      "2026-12-12T23:00:00.000Z"
    )
  })
  it("summer: local midnight is 22:00Z; 6 days back crosses the DST change", () => {
    expect(startOfDay(new Date("2026-07-01T10:00:00Z")).toISOString()).toBe(
      "2026-06-30T22:00:00.000Z"
    )
    expect(
      startOfDay(
        new Date("2026-03-30T10:00:00Z"),
        "Europe/Amsterdam",
        3
      ).toISOString()
    ).toBe("2026-03-26T23:00:00.000Z")
  })
  it("an order at 23:30Z on the 11th counts as today on the 12th (store time)", () => {
    const s = salesFrom(
      [{ created_at: "2026-12-11T23:30:00Z", captured_minor: 7 }],
      new Date("2026-12-12T15:00:00Z")
    )
    expect(s.today.orders).toBe(1)
  })
})

describe("capped approvals", () => {
  it("passes the capped flag through", async () => {
    const o = await buildOverview(
      ports({ pendingApprovals: async () => ({ pending: 100, capped: true }) })
    )
    expect((o.stores[0].approvals as any).value).toEqual({
      pending: 100,
      capped: true,
    })
  })
})

describe("unconfigured store (L4)", () => {
  it("is listed with configured=false and no supplier read", async () => {
    let called = 0
    const o = await buildOverview(
      ports({
        listStores: async () => [
          {
            ...store,
            id: "ch_x",
            market: "unconfigured",
            currency: "",
            configured: false,
          },
        ],
        supplierFindings: async () => {
          called++
          return []
        },
      })
    )
    expect(o.stores[0]).toMatchObject({ store_id: "ch_x", configured: false })
    expect(o.stores[0].supplier_stock).toEqual({
      state: "unavailable",
      reason: "store_unconfigured",
    })
    expect(called).toBe(0)
  })
})
