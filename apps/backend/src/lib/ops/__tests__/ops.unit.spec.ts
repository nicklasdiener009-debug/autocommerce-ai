import fc from "fast-check"
import { assertEventSafe, type AcEvent } from "../events"
import { DenyAllGovernance } from "../governance-port"
import {
  applyBp,
  assertCurrency,
  assertMinor,
  divCeil,
  divFloor,
  divRoundHalfUp,
  divTrunc,
  sumMinor,
} from "../money"

const base: AcEvent = {
  event_id: "01JTEST",
  type: "ac.supplier_order.accepted",
  version: 1,
  occurred_at: "2026-12-11T16:00:00Z",
  source: "supplier_order",
  store_id: "acstore_1",
  correlation_id: "order_1",
  idempotency_key: "so:1:v1",
  entity: { order_id: "order_1" },
  payload: { lines: 2 },
}

describe("ops events", () => {
  it("accepts a valid envelope", () => {
    expect(() => assertEventSafe(base)).not.toThrow()
  })
  it.each([
    [{ type: "supplier_order.accepted" }, "invalid_event_type"],
    [{ version: 2 as 1 }, "invalid_event_version"],
    [{ event_id: "" }, "invalid_event_event_id"],
    [{ occurred_at: "yesterday" }, "invalid_event_occurred_at"],
    [{ payload: { customer: { Email: "x" } } }, "event_personal_data"],
    [{ entity: { address: "x" } }, "event_personal_data"],
  ])("rejects %j", (patch, code) => {
    expect(() => assertEventSafe({ ...base, ...patch } as AcEvent)).toThrow(code)
  })
})

describe("DenyAllGovernance", () => {
  it("denies, reports paused and confirms nothing", async () => {
    const auth = await DenyAllGovernance.authorize({
      actor: { type: "system", id: "t" },
      action: "supplier_order.submit",
      store_id: null,
      market: null,
      resource: { type: "supplier_order", id: "so_1" },
      params: {},
      idempotency_key: "k",
    })
    expect(auth.decision).toBe("deny")
    expect(await DenyAllGovernance.isPaused({ action: "x" })).toBe(true)
    await expect(
      DenyAllGovernance.confirm({ idempotency_key: "k" }, { status: "failed" })
    ).resolves.toBeUndefined()
  })
})

describe("money helpers", () => {
  it("validates inputs", () => {
    expect(() => assertMinor(1.5)).toThrow("invalid_money")
    expect(() => assertMinor(Number.MAX_SAFE_INTEGER + 1)).toThrow()
    expect(assertMinor(-3)).toBe(-3)
    expect(assertCurrency("eur")).toBe("eur")
    expect(() => assertCurrency("EUR")).toThrow("invalid_currency")
    expect(() => divTrunc(1, 0)).toThrow("division_by_zero")
    expect(() => divCeil(1, 0)).toThrow("division_by_zero")
    expect(() => divFloor(1, 0)).toThrow("division_by_zero")
    expect(() => divRoundHalfUp(1, 0)).toThrow("division_by_zero")
    expect(() => sumMinor([Number.MAX_SAFE_INTEGER, 1])).toThrow("exceeds")
  })
  it("rounds known cases", () => {
    expect(divRoundHalfUp(5, 2)).toBe(3)
    expect(divRoundHalfUp(-5, 2)).toBe(-3)
    expect(divRoundHalfUp(4, 3)).toBe(1)
    expect(divRoundHalfUp(5, -2)).toBe(-3)
    expect(divCeil(-5, 2)).toBe(-2)
    expect(divFloor(-5, 2)).toBe(-3)
    expect(divCeil(5, -2)).toBe(-2)
    expect(divFloor(5, -2)).toBe(-3)
    expect(applyBp(1999, 2100, "half_up")).toBe(420)
    expect(applyBp(1999, 2100, "trunc")).toBe(419)
    expect(applyBp(1999, 2100, "ceil")).toBe(420)
    expect(applyBp(-1999, 2100, "floor")).toBe(-420)
    expect(sumMinor([1, 2, -3])).toBe(0)
  })
  it("matches exact rational arithmetic (property)", () => {
    const int = fc.integer({ min: -1_000_000_000, max: 1_000_000_000 })
    const nonZero = int.filter((d) => d !== 0)
    fc.assert(
      fc.property(int, nonZero, (n, d) => {
        const floor = divFloor(n, d)
        const ceil = divCeil(n, d)
        const trunc = divTrunc(n, d)
        const half = divRoundHalfUp(n, d)
        // floor <= n/d <= ceil, and they differ by at most 1
        expect(floor * d <= n === d > 0 || floor * d === n).toBe(true)
        expect(ceil - floor).toBeLessThanOrEqual(1)
        expect([floor, ceil]).toContain(trunc)
        expect([floor, ceil]).toContain(half)
        // half-up: |n/d - half| <= 1/2
        expect(Math.abs(2 * (n - half * d))).toBeLessThanOrEqual(Math.abs(d))
      })
    )
  })
})
