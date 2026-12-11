import fc from "fast-check"
import { assertEventSafe, type AcEvent } from "../events"
import { RecordingExceptionPort } from "../exception-port"
import {
  DenyAllGovernance,
  acEnvironment,
  resolveGovernance,
} from "../governance-port"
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
    [{ payload: { customer_email: "x" } }, "event_personal_data"],
    [{ payload: { shipping_address: { line: "x" } } }, "event_personal_data"],
    [{ payload: { access_token: "x" } }, "event_personal_data"],
    [{ payload: { client_ip: "x" } }, "event_personal_data"],
    [{ payload: { phoneNumber: "x" } }, "event_personal_data"],
    [{ payload: { name: "x" } }, "event_personal_data"],
    [{ payload: { user_agent: "x" } }, "event_personal_data"],
    [{ payload: { note: "call 06-12345678" } }, "phone_value"],
    [{ payload: { recipient_name: "x" } }, "event_personal_data"],
    [{ payload: { displayName: "x" } }, "event_personal_data"],
    [{ payload: { username: "x" } }, "event_personal_data"],
    [{ payload: { mobile: "x" } }, "event_personal_data"],
    [{ payload: { v: "0612345678" } }, "phone_value"],
    [{ payload: { v: "0031612345678" } }, "phone_value"],
    [{ payload: { v: "(020) 123-4567" } }, "phone_value"],
    [{ payload: { v: "555-123-4567" } }, "phone_value"],
    [{ payload: { note: "write to a@b.nl" } }, "email_value"],
    [{ payload: { list: ["+31 6 1234 5678"] } }, "phone_value"],
  ])("rejects %j", (patch, code) => {
    expect(() => assertEventSafe({ ...base, ...patch } as AcEvent)).toThrow(
      code
    )
  })
})

describe("event keys that are safe", () => {
  it("allows ids, carrier names and plain counts", () => {
    expect(() =>
      assertEventSafe({
        ...base,
        entity: { shipment_id: "s1", supplier_id: "sup1" },
        payload: {
          carrier_name: "dhl",
          supplier_name: "s",
          quantity: 2,
          big_number: "123456789012",
          amount: "1999",
          nested: { flag: true, n: null },
          observed_at: "2026-12-11T10:00:00Z",
          delivered_at: "2026-12-11T10:00:00.123+01:00",
          tracking_number: "1Z999AA10123456784",
          numeric_ref: "123456789012",
          order_id: "order_01JTEST1234567890123456",
          capacity: 3,
          product_name: "x",
          token_count: 12,
        },
      })
    ).not.toThrow()
  })
})

describe("resolveGovernance and environment", () => {
  it("falls back to deny-all when nothing or a non-port is registered", () => {
    expect(
      resolveGovernance({
        resolve: () => {
          throw new Error("missing")
        },
      })
    ).toBe(DenyAllGovernance)
    expect(resolveGovernance({ resolve: () => ({}) })).toBe(DenyAllGovernance)
  })
  it("returns a registered port", () => {
    const port = {
      authorize: jest.fn(),
      confirm: jest.fn(),
      isPaused: jest.fn(),
    }
    expect(resolveGovernance({ resolve: () => port })).toBe(port)
  })
  it("reads AC_ENVIRONMENT, unknown values are misconfigured", () => {
    expect(acEnvironment({})).toBe("development")
    expect(acEnvironment({ AC_ENVIRONMENT: "" })).toBe("development")
    expect(acEnvironment({ AC_ENVIRONMENT: "test" })).toBe("test")
    expect(acEnvironment({ AC_ENVIRONMENT: "staging" })).toBe("staging")
    expect(acEnvironment({ AC_ENVIRONMENT: "production" })).toBe("production")
    for (const v of ["prod", "Staging", "production ", "PRODUCTION"]) {
      expect(acEnvironment({ AC_ENVIRONMENT: v })).toBe("misconfigured")
    }
  })
  it("treats a missing AC_ENVIRONMENT on a production node as misconfigured", () => {
    expect(acEnvironment({ NODE_ENV: "production" })).toBe("misconfigured")
    expect(
      acEnvironment({ NODE_ENV: "production", AC_ENVIRONMENT: "staging" })
    ).toBe("staging")
    expect(acEnvironment({ NODE_ENV: "test" })).toBe("development")
  })
})

describe("RecordingExceptionPort", () => {
  it("dedupes on dedupe_key", async () => {
    const port = new RecordingExceptionPort()
    const input = {
      kind: "no_eligible_supplier" as const,
      severity: "high" as const,
      store_id: "s",
      subject_type: "order",
      subject_id: "o",
      dedupe_key: "k",
      reason_code: "no_offer",
      evidence: {},
      responsible_role: "ops",
      recommended_action: "review",
      retry_eligible: false,
      approval_required: false,
    }
    expect(await port.open(input)).toEqual({ id: "exc_1", created: true })
    expect(await port.open(input)).toEqual({ id: "exc_1", created: false })
    expect(port.opened).toHaveLength(1)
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
      effect_mode: "simulation",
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
    // large amount whose product with bp exceeds 2^53 but whose result fits
    expect(applyBp(9_000_000_000_000, 5000, "trunc")).toBe(4_500_000_000_000)
    expect(applyBp(5, 5000, "half_up")).toBe(3)
    expect(applyBp(-5, 5000, "half_up")).toBe(-3)
    expect(applyBp(3, 5000, "half_up")).toBe(2)
    expect(applyBp(1, 4999, "half_up")).toBe(0)
  })
  it("applyBp matches exact BigInt arithmetic (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -9_000_000_000_000, max: 9_000_000_000_000 }),
        fc.integer({ min: -20000, max: 20000 }),
        (amount, bp) => {
          const exact = BigInt(amount) * BigInt(bp)
          const floor = BigInt(applyBp(amount, bp, "floor"))
          const ceil = BigInt(applyBp(amount, bp, "ceil"))
          expect(floor * 10000n <= exact).toBe(true)
          expect(ceil * 10000n >= exact).toBe(true)
          expect(ceil - floor <= 1n).toBe(true)
        }
      )
    )
  })
  it("matches exact rational arithmetic (property)", () => {
    const int = fc.integer({ min: -90_000_000, max: 90_000_000 })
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
