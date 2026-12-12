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
