import type Stripe from "stripe"
import {
  HANDLED_EVENT_TYPES,
  amountMatches,
  checkoutOutcome,
  mapStripeEvent,
} from "../webhook"

const base = {
  id: "cs_test_1",
  object: "checkout.session",
  mode: "payment",
  status: "complete",
  payment_status: "paid",
  currency: "eur",
  amount_total: 2590,
  livemode: false,
  client_reference_id: "ref",
  metadata: { session_id: "payses_1", amount_cents: "2590", order_ref: "ref" },
  payment_intent: null,
} as unknown as Stripe.Checkout.Session

const ev = (
  type: string,
  obj: Partial<Stripe.Checkout.Session> = {},
  extra: Record<string, unknown> = {}
) =>
  ({
    id: "evt_1",
    type,
    livemode: false,
    data: { object: { ...base, ...obj } },
    ...extra,
  }) as unknown as Stripe.Event

describe("mapStripeEvent", () => {
  it("completed + paid with matching amount is captured, amount from Stripe in major units", () => {
    expect(mapStripeEvent(ev("checkout.session.completed"))).toEqual({
      action: "captured",
      session_id: "payses_1",
      order_ref: "ref",
      checkout_session_id: "cs_test_1",
      amount_cents: 2590,
      amount: "25.90",
    })
  })

  it("async_payment_succeeded is captured", () => {
    expect(
      mapStripeEvent(ev("checkout.session.async_payment_succeeded")).action
    ).toBe("captured")
  })

  it.each(["unpaid", "no_payment_required"])(
    "completed with payment_status=%s is never captured",
    (ps) => {
      const m = mapStripeEvent(
        ev("checkout.session.completed", { payment_status: ps as never })
      )
      expect(m.action).toBe("not_supported")
    }
  )

  it.each([
    ["amount", { amount_total: 2589 }],
    ["currency", { currency: "usd" }],
    [
      "metadata amount",
      { metadata: { session_id: "payses_1", amount_cents: "2589" } },
    ],
    ["missing amount", { metadata: { session_id: "payses_1" } }],
    ["session livemode", { livemode: true }],
  ])("%s mismatch is not_supported", (_name, obj) => {
    const m = mapStripeEvent(ev("checkout.session.completed", obj as never))
    expect(m.action).toBe("not_supported")
  })

  it("a livemode event is not_supported", () => {
    expect(
      mapStripeEvent(ev("checkout.session.completed", {}, { livemode: true }))
        .reason
    ).toBe("livemode")
  })

  it("failed and expired map to failed and canceled", () => {
    expect(
      mapStripeEvent(ev("checkout.session.async_payment_failed")).action
    ).toBe("failed")
    expect(mapStripeEvent(ev("checkout.session.expired")).action).toBe(
      "canceled"
    )
  })

  it("fails closed if a new event reaches the mapper before a handler exists", () => {
    const allowed = jest
      .spyOn(HANDLED_EVENT_TYPES, "includes")
      .mockReturnValueOnce(true)
    try {
      expect(mapStripeEvent(ev("checkout.session.created"))).toEqual({
        action: "not_supported",
        reason: "unhandled_event_type",
      })
    } finally {
      allowed.mockRestore()
    }
  })

  it("other events, other objects and missing session IDs are not_supported", () => {
    expect(mapStripeEvent(ev("payment_intent.succeeded")).action).toBe(
      "not_supported"
    )
    expect(
      mapStripeEvent(
        ev("checkout.session.completed", { object: "payment_intent" } as never)
      ).action
    ).toBe("not_supported")
    expect(
      mapStripeEvent(ev("checkout.session.completed", { metadata: {} })).reason
    ).toBe("missing_session_id")
    expect(
      mapStripeEvent(ev("checkout.session.completed", { mode: "subscription" }))
        .action
    ).toBe("not_supported")
  })

  it("amountMatches requires a positive integer string", () => {
    expect(amountMatches(base)).toBe(true)
    expect(
      amountMatches({
        ...base,
        metadata: { amount_cents: "0" },
        amount_total: 0,
      } as never)
    ).toBe(false)
    expect(amountMatches({ ...base, amount_total: 2590.5 } as never)).toBe(
      false
    )
  })
})

describe("checkoutOutcome (status x payment_status, session binding)", () => {
  const binding = { session_id: "payses_1", amount_cents: 2590 }
  const pi = (status: string) => ({
    id: "pi_1",
    object: "payment_intent",
    status,
  })
  it.each([
    ["complete", "paid", null, "captured"],
    ["complete", "unpaid", null, "pending_authorization"],
    ["complete", "unpaid", pi("processing"), "pending_authorization"],
    ["complete", "unpaid", pi("requires_payment_method"), "failed"],
    ["complete", "unpaid", pi("canceled"), "failed"],
    ["complete", "no_payment_required", null, "error"],
    ["open", "unpaid", null, "pending"],
    ["expired", "unpaid", null, "canceled"],
  ])(
    "%s + %s (%p) -> %s",
    (status, payment_status, payment_intent, expected) => {
      expect(
        checkoutOutcome(
          { ...base, status, payment_status, payment_intent } as never,
          binding
        )
      ).toBe(expected)
    }
  )

  it("a session bound to another Medusa session is an error, never a capture", () => {
    expect(
      checkoutOutcome(base, { session_id: "payses_2", amount_cents: 2590 })
    ).toBe("error")
  })

  it("a session for another amount is an error", () => {
    expect(
      checkoutOutcome(base, { session_id: "payses_1", amount_cents: 100 })
    ).toBe("error")
  })

  it("livemode, other currency or paid-but-different amount_total is an error", () => {
    expect(checkoutOutcome({ ...base, livemode: true } as never, binding)).toBe(
      "error"
    )
    expect(
      checkoutOutcome({ ...base, currency: "usd" } as never, binding)
    ).toBe("error")
    expect(
      checkoutOutcome({ ...base, amount_total: 1 } as never, binding)
    ).toBe("error")
  })
})
