import {
  storeNeedsAttention,
  tileValue,
  type OverviewAnswer,
} from "../ac-overview"

const ok = <T>(value: T) => ({ state: "ok" as const, value })
const un = { state: "unavailable" as const, reason: "read_failed" }
const base = (): OverviewAnswer["stores"][number] => ({
  store_id: "s",
  market: "nl",
  currency: "eur",
  sales: un,
  exceptions: ok({ critical: 0, high: 0, medium: 3, low: 1 }),
  approvals: ok({ pending: 0, capped: false }),
  support: ok({
    escalated_now: 0,
    cases_7d: 0,
    escalated_7d: 0,
    auto_handled_7d: 0,
  }),
  supplier_stock: un,
})

describe("owner overview helpers", () => {
  it("tileValue is undefined for unavailable and missing", () => {
    expect(tileValue(un)).toBeUndefined()
    expect(tileValue(undefined)).toBeUndefined()
    expect(tileValue(ok(0))).toBe(0)
  })
  it("storeNeedsAttention: quiet store false; high exception, approval or escalation true; unavailable tiles never count", () => {
    expect(storeNeedsAttention(base())).toBe(false)
    expect(
      storeNeedsAttention({ ...base(), exceptions: ok({ high: 1 }) })
    ).toBe(true)
    expect(
      storeNeedsAttention({
        ...base(),
        approvals: ok({ pending: 2, capped: false }),
      })
    ).toBe(true)
    expect(
      storeNeedsAttention({
        ...base(),
        support: ok({
          escalated_now: 1,
          cases_7d: 1,
          escalated_7d: 1,
          auto_handled_7d: 0,
        }),
      })
    ).toBe(true)
    expect(
      storeNeedsAttention({
        ...base(),
        exceptions: un,
        approvals: un,
        support: un,
      })
    ).toBe(false)
  })
})

describe("salesCapNote (B124-05)", () => {
  const { salesCapNote } = jest.requireActual("../ac-overview")
  const w = (o: Record<string, unknown> = {}) => ({
    orders: 1,
    captured_minor: 1,
    unreadable_orders: 0,
    ...o,
  })
  it("no note when the list was not capped", () => {
    expect(salesCapNote({ capped: false, today: w(), last_7_days: w() })).toBe(
      undefined
    )
  })
  it("'counts' when both windows have exact counts", () => {
    expect(
      salesCapNote({
        capped: true,
        today: w({ complete: true }),
        last_7_days: w({ orders_exact: true }),
      })
    ).toBe("counts")
  })
  it("'all' when a window count is a lower bound or the answer is older", () => {
    expect(
      salesCapNote({
        capped: true,
        today: w({ complete: true }),
        last_7_days: w({ orders_exact: false }),
      })
    ).toBe("all")
    expect(salesCapNote({ capped: true, today: w(), last_7_days: w() })).toBe(
      "all"
    )
  })
})
