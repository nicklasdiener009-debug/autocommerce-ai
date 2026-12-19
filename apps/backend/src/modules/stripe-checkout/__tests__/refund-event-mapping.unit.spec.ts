import type Stripe from "stripe"
import { isRefundEventType, mapRefundEvent, mapStripeEvent } from "../webhook"

const RID = "pprfd_01JTEST0000000000000000001"

const refund = {
  id: "re_test_1",
  object: "refund",
  amount: 1000,
  currency: "eur",
  status: "failed",
  failure_reason: "expired_or_canceled_card",
  payment_intent: "pi_test_1",
  metadata: {
    ac_refund_request_id: RID,
    ac_refund_attempt: "2",
    ac_refund_key: `ac-refund:${RID}:a2`,
  },
}

const ev = (
  type: string,
  obj: Record<string, unknown> = {},
  extra: Record<string, unknown> = {}
) =>
  ({
    id: "evt_1",
    type,
    livemode: false,
    created: 1765100000,
    data: { object: { ...refund, ...obj } },
    ...extra,
  }) as unknown as Stripe.Event

describe("mapRefundEvent (B167-02)", () => {
  it.each(["refund.failed", "refund.updated", "charge.refund.updated"])(
    "%s with a failed refund of ours maps every field",
    (type) => {
      expect(mapRefundEvent(ev(type))).toEqual({
        action: "refund_failed",
        event_type: type,
        provider_refund_id: "re_test_1",
        payment_intent_id: "pi_test_1",
        refund_request_id: RID,
        attempt: 2,
        amount_minor: 1000,
        currency: "eur",
        status: "failed",
        failure_reason: "expired_or_canceled_card",
      })
    }
  )

  it("a canceled refund maps like a failed one; an expanded payment_intent is read by id", () => {
    expect(
      mapRefundEvent(
        ev("refund.updated", {
          status: "canceled",
          failure_reason: null,
          payment_intent: { id: "pi_test_1" },
          currency: "EUR",
        })
      )
    ).toMatchObject({
      action: "refund_failed",
      status: "canceled",
      failure_reason: null,
      payment_intent_id: "pi_test_1",
      currency: "eur",
    })
  })

  it.each([
    ["pending", "status_pending"],
    ["succeeded", "status_succeeded"],
    ["requires_action", "status_requires_action"],
    ["Bad Status!", "invalid_status"],
  ])("status %s is left to the reconcile sweep (%s)", (status, reason) => {
    expect(mapRefundEvent(ev("refund.updated", { status }))).toEqual({
      action: "ignored",
      reason,
      provider_refund_id: "re_test_1",
    })
  })

  it.each<[string, Record<string, unknown>, Record<string, unknown>, string]>([
    ["live event", {}, { livemode: true }, "livemode"],
    ["live refund", { livemode: true }, {}, "livemode"],
    [
      "no payment intent",
      { payment_intent: null },
      {},
      "missing_payment_intent",
    ],
    [
      "bad payment intent",
      { payment_intent: "ch_1" },
      {},
      "missing_payment_intent",
    ],
    ["zero amount", { amount: 0 }, {}, "invalid_amount"],
    ["float amount", { amount: 10.5 }, {}, "invalid_amount"],
    ["bad currency", { currency: "euro" }, {}, "invalid_currency"],
    ["no metadata", { metadata: {} }, {}, "not_our_refund"],
    [
      "attempt 0",
      { metadata: { ...refund.metadata, ac_refund_attempt: "0" } },
      {},
      "not_our_refund",
    ],
    [
      "foreign request id",
      { metadata: { ...refund.metadata, ac_refund_request_id: "ord_1" } },
      {},
      "not_our_refund",
    ],
    [
      "key of another attempt",
      {
        metadata: { ...refund.metadata, ac_refund_key: `ac-refund:${RID}:a1` },
      },
      {},
      "metadata_inconsistent",
    ],
  ])("fails closed: %s", (_name, obj, extra, reason) => {
    expect(mapRefundEvent(ev("refund.failed", obj, extra))).toEqual({
      action: "ignored",
      reason,
      provider_refund_id: "re_test_1",
    })
  })

  it("fails closed on a non-refund object, a bad id or another event type", () => {
    expect(mapRefundEvent(ev("refund.failed", { object: "charge" }))).toEqual({
      action: "ignored",
      reason: "not_a_refund",
    })
    expect(mapRefundEvent(ev("refund.failed", { id: "x_1" }))).toEqual({
      action: "ignored",
      reason: "invalid_refund_id",
    })
    expect(mapRefundEvent(ev("charge.refunded"))).toEqual({
      action: "ignored",
      reason: "unhandled_event_type",
    })
  })

  it("an unsafe failure_reason is dropped, never logged as given", () => {
    expect(
      mapRefundEvent(ev("refund.failed", { failure_reason: "Some <b>text" }))
    ).toMatchObject({ action: "refund_failed", failure_reason: null })
  })

  it("refund events are not checkout events", () => {
    expect(isRefundEventType("charge.refund.updated")).toBe(true)
    expect(isRefundEventType("charge.refunded")).toBe(false)
    expect(mapStripeEvent(ev("refund.failed")).action).toBe("not_supported")
  })
})
