import type Stripe from "stripe"
import { mapDisputeEvent, mapStripeEvent } from "../webhook"

const NOW = new Date("2026-12-18T12:00:00.000Z")

const dispute = {
  id: "dp_test_1",
  object: "dispute",
  amount: 2590,
  currency: "eur",
  charge: "ch_test_1",
  payment_intent: "pi_test_1",
  status: "needs_response",
  reason: "fraudulent",
  livemode: false,
  created: 1765000000,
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
    data: { object: { ...dispute, ...obj } },
    ...extra,
  }) as unknown as Stripe.Event

describe("mapDisputeEvent (B157-02)", () => {
  it("created with funds withdrawn maps every field", () => {
    expect(mapDisputeEvent(ev("charge.dispute.created"), NOW)).toEqual({
      action: "dispute",
      event_type: "charge.dispute.created",
      dispute_id: "dp_test_1",
      payment_intent_id: "pi_test_1",
      charge_id: "ch_test_1",
      amount_minor: 2590,
      currency: "eur",
      status: "needs_response",
      reason: "fraudulent",
      funds_withdrawn: true,
      funds_reinstated: false,
      dispute_created_at: new Date(1765000000 * 1000),
      event_created_at: new Date(1765100000 * 1000),
    })
  })

  it("an inquiry (warning_*) moves no money", () => {
    const m = mapDisputeEvent(
      ev("charge.dispute.created", { status: "warning_needs_response" })
    )
    expect(m).toMatchObject({ action: "dispute", funds_withdrawn: false })
  })

  it.each([
    ["won", true, true],
    ["lost", true, false],
    ["warning_closed", false, false],
    ["prevented", false, false],
  ])(
    "closed %s: funds_withdrawn=%s funds_reinstated=%s",
    (status, withdrawn, reinstated) => {
      expect(
        mapDisputeEvent(ev("charge.dispute.closed", { status }))
      ).toMatchObject({
        action: "dispute",
        funds_withdrawn: withdrawn,
        funds_reinstated: reinstated,
      })
    }
  )

  it.each([
    ["charge.dispute.funds_withdrawn", "needs_response", true, false],
    // an inquiry turning into a chargeback: the event says the money moved
    ["charge.dispute.funds_withdrawn", "warning_needs_response", true, false],
    ["charge.dispute.funds_reinstated", "under_review", true, true],
    ["charge.dispute.funds_reinstated", "won", true, true],
  ])(
    "%s (%s): funds_withdrawn=%s funds_reinstated=%s",
    (type, status, withdrawn, reinstated) => {
      expect(mapDisputeEvent(ev(type, { status }))).toMatchObject({
        action: "dispute",
        event_type: type,
        funds_withdrawn: withdrawn,
        funds_reinstated: reinstated,
      })
    }
  )

  it("expanded payment_intent and charge objects give their ids", () => {
    expect(
      mapDisputeEvent(
        ev("charge.dispute.created", {
          payment_intent: { id: "pi_test_2" },
          charge: { id: "ch_test_2" },
        })
      )
    ).toMatchObject({ payment_intent_id: "pi_test_2", charge_id: "ch_test_2" })
  })

  it.each([
    ["charge.dispute.updated", {}, {}, "unhandled_event_type"],
    ["charge.dispute.updated", { status: "won" }, {}, "unhandled_event_type"],
    ["charge.dispute.created", { object: "charge" }, {}, "not_a_dispute"],
    ["charge.dispute.created", { id: "bad id" }, {}, "invalid_dispute_id"],
    ["charge.dispute.created", {}, { livemode: true }, "livemode"],
    ["charge.dispute.created", { livemode: true }, {}, "livemode"],
    [
      "charge.dispute.created",
      { payment_intent: null },
      {},
      "missing_payment_intent",
    ],
    [
      "charge.dispute.created",
      { payment_intent: "pi bad" },
      {},
      "missing_payment_intent",
    ],
    ["charge.dispute.created", { amount: 0 }, {}, "invalid_amount"],
    ["charge.dispute.created", { amount: -5 }, {}, "invalid_amount"],
    ["charge.dispute.created", { amount: 12.5 }, {}, "invalid_amount"],
    ["charge.dispute.created", { amount: "2590" }, {}, "invalid_amount"],
    ["charge.dispute.created", { currency: "EURO" }, {}, "invalid_currency"],
    ["charge.dispute.created", { status: "Bad Status" }, {}, "invalid_status"],
    [
      "charge.dispute.closed",
      { status: "needs_response" },
      {},
      "status_not_final",
    ],
  ])("%s %j %j is refused: %s", (type, obj, extra, reason) => {
    expect(mapDisputeEvent(ev(type, obj, extra))).toMatchObject({
      action: "not_supported",
      reason,
    })
  })

  it("an unreadable reason or charge is dropped, not trusted", () => {
    expect(
      mapDisputeEvent(
        ev("charge.dispute.created", { reason: "<b>x</b>", charge: "x" })
      )
    ).toMatchObject({ action: "dispute", reason: null, charge_id: null })
  })

  it("dispute events never map to a payment-session action", () => {
    for (const t of [
      "charge.dispute.created",
      "charge.dispute.closed",
      "charge.dispute.funds_withdrawn",
      "charge.dispute.funds_reinstated",
    ]) {
      expect(mapStripeEvent(ev(t)).action).toBe("not_supported")
    }
  })
})
