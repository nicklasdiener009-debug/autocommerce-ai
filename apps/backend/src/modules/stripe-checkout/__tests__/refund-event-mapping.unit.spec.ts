import type Stripe from "stripe"
import { isRefundEventType, mapRefundEvent } from "../webhook"

/** B183-09: pure mapping of refund.failed / charge.refund.updated; fails closed. */
const ev = (
  type: string,
  object: Record<string, unknown> = {},
  over: Record<string, unknown> = {}
) =>
  ({
    id: "evt_1",
    type,
    livemode: false,
    data: {
      object: {
        id: "re_test_1",
        object: "refund",
        amount: 1000,
        currency: "eur",
        status: type === "refund.failed" ? "failed" : "succeeded",
        payment_intent: "pi_test_1",
        metadata: {
          ac_refund_request_id: "pprfd_01ABC",
          ac_refund_attempt: "2",
          ac_refund_key: "ac-refund:pprfd_01ABC:a2",
        },
        ...object,
      },
    },
    ...over,
  }) as unknown as Stripe.Event

describe("mapRefundEvent", () => {
  it("handles exactly refund.failed and charge.refund.updated", () => {
    expect(isRefundEventType("refund.failed")).toBe(true)
    expect(isRefundEventType("charge.refund.updated")).toBe(true)
    expect(isRefundEventType("refund.updated")).toBe(false)
    expect(isRefundEventType("charge.refunded")).toBe(false)
    expect(mapRefundEvent(ev("refund.updated"))).toEqual({
      action: "not_supported",
      reason: "unhandled_event_type",
    })
  })

  it("maps a refund.failed with our metadata", () => {
    expect(mapRefundEvent(ev("refund.failed"))).toEqual({
      action: "refund",
      event_type: "refund.failed",
      refund_id: "re_test_1",
      refund_request_id: "pprfd_01ABC",
      attempt: 2,
      payment_intent_id: "pi_test_1",
      status: "failed",
      amount_minor: 1000,
      currency: "eur",
    })
  })

  it("maps a charge.refund.updated without metadata (looked up by refund id) and an expanded payment_intent", () => {
    const m = mapRefundEvent(
      ev("charge.refund.updated", {
        metadata: {},
        payment_intent: { id: "pi_test_2" },
        status: "pending",
      })
    )
    expect(m).toMatchObject({
      action: "refund",
      refund_request_id: null,
      attempt: null,
      payment_intent_id: "pi_test_2",
      status: "pending",
    })
  })

  it.each<[string, Stripe.Event, string]>([
    ["livemode event", ev("refund.failed", {}, { livemode: true }), "livemode"],
    [
      "livemode missing",
      ev("refund.failed", {}, { livemode: undefined }),
      "livemode",
    ],
    ["not a refund", ev("refund.failed", { object: "charge" }), "not_a_refund"],
    ["bad refund id", ev("refund.failed", { id: "ch_1" }), "invalid_refund_id"],
    [
      "non-string refund id",
      ev("refund.failed", { id: 7 }),
      "invalid_refund_id",
    ],
    [
      "missing status",
      ev("charge.refund.updated", { status: undefined }),
      "invalid_status",
    ],
    [
      "non-string currency",
      ev("refund.failed", { currency: 5 }),
      "invalid_currency",
    ],
    [
      "unknown status",
      ev("charge.refund.updated", { status: "weird" }),
      "invalid_status",
    ],
    [
      "refund.failed that is not failed",
      ev("refund.failed", { status: "succeeded" }),
      "status_not_failed",
    ],
    ["negative amount", ev("refund.failed", { amount: -1 }), "invalid_amount"],
    [
      "fractional amount",
      ev("refund.failed", { amount: 10.5 }),
      "invalid_amount",
    ],
    [
      "string amount",
      ev("refund.failed", { amount: "1000" }),
      "invalid_amount",
    ],
    [
      "bad currency",
      ev("refund.failed", { currency: "EUR" }),
      "invalid_currency",
    ],
    [
      "bad payment intent",
      ev("refund.failed", { payment_intent: "ch_1" }),
      "invalid_payment_intent",
    ],
    [
      "half metadata",
      ev("refund.failed", { metadata: { ac_refund_request_id: "pprfd_1" } }),
      "invalid_metadata",
    ],
    [
      "attempt zero",
      ev("refund.failed", {
        metadata: { ac_refund_request_id: "pprfd_1", ac_refund_attempt: "0" },
      }),
      "invalid_metadata",
    ],
    [
      "id with spaces",
      ev("refund.failed", {
        metadata: { ac_refund_request_id: "a b", ac_refund_attempt: "1" },
      }),
      "invalid_metadata",
    ],
  ])("fails closed on %s", (_l, e, reason) => {
    expect(mapRefundEvent(e)).toMatchObject({ action: "not_supported", reason })
  })

  it("a canceled refund is accepted on refund.failed", () => {
    expect(
      mapRefundEvent(ev("refund.failed", { status: "canceled" }))
    ).toMatchObject({ action: "refund", status: "canceled" })
  })
})
