import { mapStripeEvent } from "../../modules/stripe-checkout/webhook"

/**
 * AG-015-18: malformed, hostile or duplicate webhook payloads (already
 * signature-verified, so only the shape is faulty). The mapper must never
 * throw into the webhook route and must never answer "captured" unless the
 * session is a paid, consistent TEST checkout session.
 */
const session = (over: Record<string, unknown> = {}) => ({
  id: "cs_test_1",
  object: "checkout.session",
  mode: "payment",
  livemode: false,
  payment_status: "paid",
  amount_total: 1295,
  currency: "eur",
  client_reference_id: "AbCdEfGhIjKlMnOpQrStUv",
  metadata: {
    session_id: "payses_1",
    amount_cents: "1295",
    order_ref: "AbCdEfGhIjKlMnOpQrStUv",
  },
  ...over,
})
const ev = (
  type: string,
  object: unknown,
  over: Record<string, unknown> = {}
) => ({ id: "evt_1", type, livemode: false, data: { object }, ...over }) as any

describe("webhook payload faults", () => {
  it("a good paid event is captured; the identical duplicate maps identically (idempotent mapping)", () => {
    const a = mapStripeEvent(ev("checkout.session.completed", session()))
    const b = mapStripeEvent(ev("checkout.session.completed", session()))
    expect(a.action).toBe("captured")
    expect(b).toEqual(a)
  })

  it.each([
    [
      "no data",
      { id: "e", type: "checkout.session.completed", livemode: false },
    ],
    [
      "data null",
      {
        id: "e",
        type: "checkout.session.completed",
        livemode: false,
        data: null,
      },
    ],
    ["object null", ev("checkout.session.completed", null)],
    ["object a string", ev("checkout.session.completed", "cs_test_1")],
    ["object an array", ev("checkout.session.completed", [])],
    [
      "wrong object kind",
      ev("checkout.session.completed", session({ object: "charge" })),
    ],
    ["unknown type", ev("charge.refunded", session())],
    ["type missing", { data: { object: session() }, livemode: false }],
  ])("%s never throws and is never captured", (_n, e) => {
    let r: ReturnType<typeof mapStripeEvent> | undefined
    expect(() => {
      r = mapStripeEvent(e as any)
    }).not.toThrow()
    expect(r!.action).not.toBe("captured")
  })

  it.each([
    [
      "livemode session",
      ev("checkout.session.completed", session({ livemode: true })),
    ],
    [
      "livemode event",
      ev("checkout.session.completed", session(), { livemode: true }),
    ],
    [
      "livemode missing",
      ev("checkout.session.completed", session({ livemode: undefined })),
    ],
    [
      "unpaid",
      ev("checkout.session.completed", session({ payment_status: "unpaid" })),
    ],
    [
      "no_payment_required",
      ev(
        "checkout.session.completed",
        session({ payment_status: "no_payment_required" })
      ),
    ],
    [
      "amount string",
      ev("checkout.session.completed", session({ amount_total: "1295" })),
    ],
    [
      "amount float",
      ev("checkout.session.completed", session({ amount_total: 12.95 })),
    ],
    [
      "amount null",
      ev("checkout.session.completed", session({ amount_total: null })),
    ],
    [
      "amount negative",
      ev(
        "checkout.session.completed",
        session({
          amount_total: -1295,
          metadata: { session_id: "p", amount_cents: "-1295" },
        })
      ),
    ],
    [
      "amount differs from bound amount",
      ev("checkout.session.completed", session({ amount_total: 1 })),
    ],
    [
      "metadata missing",
      ev("checkout.session.completed", session({ metadata: null })),
    ],
    [
      "no session id",
      ev(
        "checkout.session.completed",
        session({ metadata: {}, client_reference_id: null })
      ),
    ],
    [
      "subscription mode",
      ev("checkout.session.completed", session({ mode: "subscription" })),
    ],
    [
      "async payment not settled",
      ev(
        "checkout.session.async_payment_succeeded",
        session({ payment_status: "unpaid" })
      ),
    ],
  ])("%s is not captured", (_n, e) => {
    expect(mapStripeEvent(e).action).not.toBe("captured")
  })
})
