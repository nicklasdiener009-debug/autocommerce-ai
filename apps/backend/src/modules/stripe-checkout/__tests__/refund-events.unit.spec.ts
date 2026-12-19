import { refundFailureFromEvent } from "../refund-events"

/** B134-09: which Stripe events report a failed refund, and what we read. */
const refund = (over: Record<string, unknown> = {}) => ({
  id: "re_test123",
  object: "refund",
  amount: 900,
  currency: "eur",
  status: "failed",
  failure_reason: "expired_or_canceled_card",
  metadata: {
    ac_refund_request_id: "pprfd_01ABC",
    ac_refund_attempt: "2",
    ac_refund_key: "ac-refund:pprfd_01ABC:a2",
  },
  ...over,
})

describe("refundFailureFromEvent (B134-09)", () => {
  it("leaves non-refund events to the caller", () => {
    for (const type of [
      "checkout.session.completed",
      "charge.refunded",
      "payment_intent.succeeded",
      undefined,
    ])
      expect(
        refundFailureFromEvent({ type, data: { object: refund() } })
      ).toBeUndefined()
  })

  it.each(["refund.failed", "refund.updated", "charge.refund.updated"])(
    "reads a failed refund from %s",
    (type) => {
      expect(
        refundFailureFromEvent({ type, data: { object: refund() } })
      ).toEqual({
        id: "re_test123",
        status: "failed",
        amount_minor: 900,
        currency: "eur",
        refund_request_id: "pprfd_01ABC",
        attempt: 2,
        failure_reason: "expired_or_canceled_card",
      })
    }
  )

  it("treats canceled like failed (no money moved)", () => {
    expect(
      refundFailureFromEvent({
        type: "refund.updated",
        data: { object: refund({ status: "canceled" }) },
      })?.status
    ).toBe("canceled")
  })

  it.each(["pending", "succeeded", "requires_action"])(
    "acknowledges a %s refund update with nothing to do",
    (status) => {
      expect(
        refundFailureFromEvent({
          type: "refund.updated",
          data: { object: refund({ status }) },
        })
      ).toBeNull()
    }
  )

  it("acknowledges an unusable object", () => {
    for (const object of [
      null,
      {},
      refund({ id: "ch_123" }),
      refund({ object: "charge" }),
      refund({ amount: -1 }),
      refund({ currency: "EUR" }),
    ])
      expect(
        refundFailureFromEvent({ type: "refund.failed", data: { object } })
      ).toBeNull()
  })

  it("ignores foreign or malformed metadata and odd failure reasons", () => {
    const f = refundFailureFromEvent({
      type: "refund.failed",
      data: {
        object: refund({
          metadata: {
            ac_refund_request_id: "x'; drop",
            ac_refund_attempt: "0",
          },
          failure_reason: "Some <b>text</b>",
        }),
      },
    })
    expect(f).toMatchObject({
      refund_request_id: null,
      attempt: null,
      failure_reason: null,
    })
    expect(
      refundFailureFromEvent({
        type: "refund.failed",
        data: { object: refund({ metadata: null }) },
      })
    ).toMatchObject({ refund_request_id: null, attempt: null })
  })
})
