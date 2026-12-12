import fc from "fast-check"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../checkout/constants"
import {
  capturedPayments,
  captureDay,
  checkedUntil,
  lineTotalMinor,
  needsWrite,
  newestValue,
  paymentFacts,
  paymentRef,
  planOrder,
  vatBp,
  withoutVat,
} from "../map"
import { amsterdamDay, previousDay } from "../days"
import { intent, order, refund, STORE } from "./fakes"

/** Pure mapping of AG-008-04. */
describe("paymentFacts", () => {
  it("reads the fee and the succeeded refunds", () => {
    expect(
      paymentFacts(intent(62), [
        refund(100),
        refund(50, { status: "canceled" }),
        refund(25, { status: null }),
        refund(10),
      ])
    ).toEqual({ ok: true, fee: 62n, refunded: 110n })
  })

  it.each([
    ["a live PaymentIntent", intent(1, { livemode: true }), [], "live_mode"],
    [
      "a live charge",
      intent(1, {
        latest_charge: {
          livemode: true,
          currency: "eur",
          balance_transaction: { fee: 1, currency: "eur" },
        },
      }),
      [],
      "live_mode",
    ],
    ["a USD PaymentIntent", intent(1, { currency: "usd" }), [], "not_eur"],
    [
      "a payment that did not succeed",
      intent(1, { status: "processing" }),
      [],
      "payment_not_succeeded",
    ],
    ["no charge", intent(1, { latest_charge: null }), [], "fee_unavailable"],
    [
      "an unexpanded charge",
      intent(1, { latest_charge: "ch_1" }),
      [],
      "fee_unavailable",
    ],
    [
      "a USD charge",
      intent(1, {
        latest_charge: {
          livemode: false,
          currency: "usd",
          balance_transaction: { fee: 1, currency: "eur" },
        },
      }),
      [],
      "not_eur",
    ],
    [
      "no balance transaction yet",
      intent(1, {
        latest_charge: {
          livemode: false,
          currency: "eur",
          balance_transaction: null,
        },
      }),
      [],
      "fee_unavailable",
    ],
    [
      "a fee settled in USD",
      intent(1, {
        latest_charge: {
          livemode: false,
          currency: "eur",
          balance_transaction: { fee: 1, currency: "usd" },
        },
      }),
      [],
      "not_eur",
    ],
    ["a negative fee", intent(-1), [], "invalid_amount"],
    ["a fractional fee", intent(1.5), [], "invalid_amount"],
    [
      "a pending refund",
      intent(1),
      [refund(5, { status: "pending" })],
      "refund_pending",
    ],
    [
      "a refund that needs action",
      intent(1),
      [refund(5, { status: "requires_action" })],
      "refund_pending",
    ],
    ["a USD refund", intent(1), [refund(5, { currency: "usd" })], "not_eur"],
    ["a fractional refund", intent(1), [refund(0.5)], "invalid_amount"],
  ])("fails closed on %s", (_n, pi, refunds, code) => {
    expect(paymentFacts(pi as any, refunds as any)).toEqual({ ok: false, code })
  })
})

describe("paymentRef", () => {
  it("prefers the stored PaymentIntent, else the Checkout Session", () => {
    expect(
      paymentRef({
        payment_intent_id: "pi_1",
        checkout_session_id: "cs_test_a",
      })
    ).toEqual({ payment_intent: "pi_1" })
    expect(
      paymentRef({ payment_intent_id: "x", checkout_session_id: "cs_a" })
    ).toEqual({
      checkout_session: "cs_a",
    })
    expect(paymentRef({ checkout_session_id: "cs_bad id" })).toBeNull()
    expect(paymentRef(null)).toBeNull()
    expect(paymentRef(undefined)).toBeNull()
  })
})

describe("capturedPayments", () => {
  it("keeps captured payments of our provider in completed collections", () => {
    const ours = {
      provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
      captured_at: "2026-12-01",
    }
    expect(capturedPayments({ id: "o" })).toEqual([])
    expect(
      capturedPayments({
        id: "o",
        payment_collections: [
          { status: "completed", payments: null },
          {
            status: "completed",
            payments: [
              null as any,
              ours,
              { ...ours, captured_at: null },
              { ...ours, provider_id: "pp_system_default" },
            ],
          },
          { status: "authorized", payments: [ours] },
          null as any,
        ],
      })
    ).toEqual([ours])
  })
})

describe("captureDay", () => {
  it("is the Amsterdam day of the earliest capture", () => {
    expect(
      captureDay([
        { captured_at: "2026-12-02T10:00:00Z" },
        { captured_at: new Date("2026-11-30T23:30:00Z") },
        { captured_at: "garbage" },
      ])
    ).toBe("2026-12-01")
    expect(captureDay([{ captured_at: "garbage" }])).toBeNull()
  })
})

describe("days", () => {
  it("counts days in Amsterdam, across DST and month ends", () => {
    expect(amsterdamDay(new Date("2026-06-30T22:30:00Z"))).toBe("2026-07-01")
    expect(amsterdamDay(new Date("2026-12-31T22:59:59Z"))).toBe("2026-12-31")
    expect(previousDay("2026-03-01")).toBe("2026-02-28")
    expect(previousDay("2027-01-01")).toBe("2026-12-31")
  })
})

describe("lineTotalMinor and vatBp", () => {
  it("reads Medusa amounts and refuses unusable ones", () => {
    expect(lineTotalMinor("24.99")).toBe("2499")
    expect(lineTotalMinor(10)).toBe("1000")
    expect(lineTotalMinor({ value: "1.005" })).toBe("101")
    expect(lineTotalMinor("-1")).toBeNull()
    expect(lineTotalMinor("abc")).toBeNull()
    expect(lineTotalMinor(null)).toBeNull()
    expect(lineTotalMinor(undefined)).toBeNull()
  })

  it("sums tax rates in basis points", () => {
    expect(vatBp([{ rate: 21 }])).toBe(2100n)
    expect(vatBp([{ rate: "9" }, { rate: { value: "0.5" } }])).toBe(950n)
    expect(vatBp([{ rate: { numeric: 19 } }])).toBe(1900n)
    expect(vatBp([])).toBeNull()
    expect(vatBp(null)).toBeNull()
    expect(vatBp([{ rate: -1 }])).toBeNull()
    expect(vatBp([{}])).toBeNull()
    expect(vatBp([null as any])).toBeNull()
  })
})

describe("withoutVat", () => {
  it("rounds half up like contribution-v1", () => {
    expect(withoutVat(1210n, 2100n)).toBe(1000n)
    expect(withoutVat(1n, 0n)).toBe(1n)
    // 1.5 / 1.21 = 1.2396... -> 1; 3 / 1.21 = 2.479 -> 2
    expect(withoutVat(3n, 2100n)).toBe(2n)
    expect(withoutVat(0n, 2100n)).toBe(0n)
  })
})

describe("planOrder", () => {
  const facts = { fee: 7n, refunded: 0n }

  it("refuses orders without lines or with unusable lines", () => {
    expect(planOrder(order("o", []), STORE, "2026-12-01", facts)).toEqual({
      ok: false,
      code: "invalid_order",
    })
    expect(
      planOrder({ ...order("o", []), items: null }, STORE, "2026-12-01", facts)
    ).toEqual({ ok: false, code: "invalid_order" })
    expect(
      planOrder(
        { ...order("o", []), items: [{ id: "", total: "1" }] },
        STORE,
        "2026-12-01",
        facts
      )
    ).toEqual({ ok: false, code: "invalid_order" })
  })

  it("blocks a refund above the single line's total instead of booking shipping twice (IR-W2-86 M1)", () => {
    // Line 25.90 incl. shipping 4.95: a Stripe refund of 30.85 is not the line's.
    const o = order("o", [{ id: "l", total: "25.9" }])
    const r = planOrder(o, STORE, "d", { fee: 7n, refunded: 3085n })
    expect(r).toMatchObject({
      ok: true,
      plan: { blocked: "refund_needs_split" },
    })
    if (!r.ok) throw new Error("unreachable")
    expect(r.plan.drafts.map((d) => d.kind)).toEqual(["payment_fee_minor"])
    // Up to the line total it is still the line's refund.
    const full = planOrder(o, STORE, "d", { fee: 7n, refunded: 2590n })
    expect(full).toMatchObject({ ok: true, plan: { blocked: null } })
  })

  it("writes a refund of 0 for a single line without refunds", () => {
    const r = planOrder(
      order("o", [{ id: "l", total: "100" }]),
      STORE,
      "d",
      facts
    )
    expect(r).toEqual({
      ok: true,
      plan: {
        capture_day: "d",
        blocked: null,
        drafts: [
          {
            kind: "payment_fee_minor",
            store_id: STORE,
            order_id: "o",
            order_line_id: "l",
            value: "7",
          },
          {
            kind: "refund_minor",
            store_id: STORE,
            order_id: "o",
            order_line_id: "l",
            value: "0",
          },
        ],
      },
    })
  })

  it("fee shares always add up to the Stripe fee (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        fc.array(fc.integer({ min: 0, max: 10_000_000 }), {
          minLength: 1,
          maxLength: 20,
        }),
        (fee, totals) => {
          const r = planOrder(
            order(
              "o",
              totals.map((t, i) => ({ id: `l${i}`, total: String(t / 100) }))
            ),
            STORE,
            "d",
            { fee: BigInt(fee), refunded: 0n }
          )
          if (!r.ok) return false
          const fees = r.plan.drafts.filter(
            (d) => d.kind === "payment_fee_minor"
          )
          return (
            fees.length === totals.length &&
            fees.reduce((a, d) => a + BigInt(d.value), 0n) === BigInt(fee)
          )
        }
      )
    )
  })
})

describe("newestValue and needsWrite", () => {
  const row = (
    id: string,
    store_id: string | null,
    value: string,
    t: number
  ) => ({
    id,
    store_id,
    value,
    entered_at: new Date(t),
  })

  it("takes the newest row of the store or without a store; ties by ID", () => {
    expect(newestValue([], STORE)).toBeNull()
    expect(
      newestValue(
        [
          row("a", STORE, "1", 1),
          row("b", null, "2", 2),
          row("c", "sc_x", "3", 9),
        ],
        STORE
      )
    ).toBe("2")
    expect(
      newestValue([row("b", STORE, "1", 5), row("a", STORE, "2", 5)], STORE)
    ).toBe("1")
    expect(
      newestValue([row("a", STORE, "1", 5), row("b", STORE, "2", 5)], STORE)
    ).toBe("2")
  })

  it("writes changed values and new ones, but no first refund of 0", () => {
    const d = (kind: any, value: string) =>
      ({
        kind,
        value,
        store_id: STORE,
        order_id: "o",
        order_line_id: "l",
      }) as const
    expect(needsWrite(d("payment_fee_minor", "0"), null)).toBe(true)
    expect(needsWrite(d("refund_minor", "0"), null)).toBe(false)
    expect(needsWrite(d("refund_minor", "5"), null)).toBe(true)
    expect(needsWrite(d("refund_minor", "0"), "5")).toBe(true)
    expect(needsWrite(d("refund_minor", "5"), "5")).toBe(false)
  })
})

describe("checkedUntil", () => {
  it("is yesterday, held before the earliest blocked day", () => {
    expect(checkedUntil("2026-12-11", [])).toBe("2026-12-10")
    expect(checkedUntil("2026-12-11", ["2026-12-11"])).toBe("2026-12-10")
    expect(
      checkedUntil("2026-12-11", ["2026-12-08", "2026-12-03", "2026-12-05"])
    ).toBe("2026-12-02")
  })
})
