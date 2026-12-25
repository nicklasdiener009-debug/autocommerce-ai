/**
 * B181-02: Stripe webhook event coverage on the synchronous guard (Stripe
 * mocked, no network, no real signature). For each event family: the first
 * delivery has its effect once, a replay is answered 200 duplicate with no
 * second effect, a failed handler releases the claim, out-of-order delivery
 * does not break the capture. Signature failure claims nothing.
 */
const mockVerify = jest.fn()
jest.mock("../../../modules/stripe-checkout/signature", () => ({
  verifyStripeEventAny: (...a: unknown[]) => mockVerify(...a),
}))
jest.mock("../../../lib/checkout/cart-binding", () => ({
  verifyBinding: jest.fn(async () => ({ ok: true })),
  flagAttention: jest.fn(),
}))
const mockRecordDispute = jest.fn()
jest.mock("../../../workflows/finance/disputes", () => ({
  recordStripeDispute: (...a: unknown[]) => mockRecordDispute(...a),
}))

const mockApplyRefund = jest.fn()
const mockRecordFailure = jest.fn()
jest.mock("../../../workflows/post-purchase/flows", () => ({
  applyStripeRefundEvent: (...a: unknown[]) => mockApplyRefund(...a),
  handleProviderRefundFailure: (...a: unknown[]) => mockRecordFailure(...a),
}))

import { stripeWebhookGuard } from "../stripe-webhook"
import { PostPurchaseError } from "../../../lib/post-purchase/errors"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../lib/checkout/constants"

const SESSION = {
  id: "payses_1",
  provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
  amount: 25.9,
  currency_code: "eur",
  data: { cart_id: "cart_1" },
}

const checkout = (id: string, type: string) => ({
  id,
  type,
  livemode: false,
  data: {
    object: {
      id: "cs_test_1",
      object: "checkout.session",
      mode: "payment",
      status: "complete",
      payment_status: "paid",
      currency: "eur",
      amount_total: 2590,
      livemode: false,
      metadata: {
        session_id: "payses_1",
        amount_cents: "2590",
        order_ref: "r",
      },
    },
  },
})

const refundEvent = (id: string, type: string) => ({
  id,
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
    },
  },
})

const intentEvent = (id: string, type: string) => ({
  id,
  type,
  livemode: false,
  data: {
    object: { id: "pi_test_1", object: "payment_intent", amount: 2590 },
  },
})

const disputeEvent = (id: string, type: string) => ({
  id,
  type,
  livemode: false,
  data: {
    object: {
      id: "dp_test_1",
      object: "dispute",
      amount: 2590,
      currency: "eur",
      charge: "ch_test_1",
      payment_intent: "pi_test_1",
      status: type === "charge.dispute.closed" ? "lost" : "needs_response",
      reason: "fraudulent",
      livemode: false,
      created: 1765000000,
    },
  },
})

function world() {
  const claimed = new Set<string>()
  const orderAccess = {
    claimStripeEvent: jest.fn(async (id: string) => {
      if (claimed.has(id)) return false
      claimed.add(id)
      return true
    }),
    releaseStripeEvent: jest.fn(async (id: string) => void claimed.delete(id)),
  }
  const query = { graph: jest.fn(async () => ({ data: [SESSION] })) }
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { claimed, orderAccess, query, logger }
}

async function deliver(
  w: ReturnType<typeof world>,
  event: unknown,
  opts: { badSignature?: boolean } = {}
) {
  if (opts.badSignature) {
    mockVerify.mockImplementation(() => {
      throw new Error("bad signature")
    })
  } else {
    mockVerify.mockReturnValue(event)
  }
  const next = jest.fn()
  const listeners: Record<string, () => void> = {}
  const res: any = {
    statusCode: 200,
    on: (e: string, f: () => void) => (listeners[e] = f),
    status(c: number) {
      res.statusCode = c
      return res
    },
    json(b: unknown) {
      res.body = b
      listeners.finish?.()
      return res
    },
  }
  const req: any = {
    headers: { "stripe-signature": "t=1,v1=x" },
    rawBody: Buffer.from("{}"),
    scope: {
      resolve: (k: string) => {
        if (/order.?access/i.test(k)) return w.orderAccess
        if (/query/i.test(k)) return w.query
        if (/logger/i.test(k)) return w.logger
        return undefined
      },
    },
  }
  await stripeWebhookGuard(req, res, next)
  // Let the fire-and-forget release run.
  await new Promise((r) => setImmediate(r))
  return { res, next }
}

beforeEach(() => {
  mockVerify.mockReset()
  mockRecordDispute.mockReset().mockResolvedValue(undefined)
  mockRecordFailure.mockReset().mockResolvedValue({ handled: true })
  mockApplyRefund
    .mockReset()
    .mockResolvedValue({ result: "applied", refund_request_id: "pprfd_1" })
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_" + "test"
})

describe("events passed through to Medusa (replay: exactly one effect)", () => {
  const PASS: [string, (id: string) => unknown][] = [
    // refund.failed and charge.refund.updated are handled by the guard (B183-09, below);
    // refund.updated is handled by the guard too (B134-09, below).
    [
      "payment_intent.succeeded",
      (id) => intentEvent(id, "payment_intent.succeeded"),
    ],
    [
      "payment_intent.payment_failed",
      (id) => intentEvent(id, "payment_intent.payment_failed"),
    ],
    [
      "payment_intent.canceled",
      (id) => intentEvent(id, "payment_intent.canceled"),
    ],
    [
      "checkout.session.completed",
      (id) => checkout(id, "checkout.session.completed"),
    ],
    [
      "checkout.session.expired",
      (id) => checkout(id, "checkout.session.expired"),
    ],
  ]
  it.each(PASS)(
    "%s: first delivery passes once, replay is 200 duplicate",
    async (_t, make) => {
      const w = world()
      const first = await deliver(w, make("evt_a1"))
      expect(first.next).toHaveBeenCalledTimes(1)
      const queryCalls = w.query.graph.mock.calls.length
      const again = await deliver(w, make("evt_a1"))
      expect(again.next).not.toHaveBeenCalled()
      expect(again.res.statusCode).toBe(200)
      expect(again.res.body).toEqual({ received: true, duplicate: true })
      expect(w.query.graph.mock.calls.length).toBe(queryCalls)
    }
  )

  it.each(["refund.failed", "charge.refund.updated"])(
    "%s is never treated as a capture (no session lookup, no binding check, never reaches Medusa)",
    async (type) => {
      const w = world()
      const r = await deliver(w, refundEvent("evt_b1", type))
      expect(r.next).not.toHaveBeenCalled()
      expect(r.res.statusCode).toBe(200)
      expect(w.query.graph).not.toHaveBeenCalled()
    }
  )

  it("refund.updated without a failure is acknowledged 200 by the guard (B134-09): never reaches Medusa, no session lookup, no refund applied", async () => {
    const w = world()
    const r = await deliver(w, refundEvent("evt_b2", "refund.updated"))
    expect(r.next).not.toHaveBeenCalled()
    expect(r.res.statusCode).toBe(200)
    expect(w.query.graph).not.toHaveBeenCalled()
    expect(mockApplyRefund).not.toHaveBeenCalled()
  })

  it("refund.updated with a failed status is recorded by the B134-09 recorder (200, never Medusa)", async () => {
    const w = world()
    const ev = refundEvent("evt_b3", "refund.updated") as any
    ev.data.object.status = "failed"
    const r = await deliver(w, ev)
    expect(r.next).not.toHaveBeenCalled()
    expect(r.res.statusCode).toBe(200)
    expect(mockRecordFailure).toHaveBeenCalledTimes(1)
    expect(mockApplyRefund).not.toHaveBeenCalled()
  })

  it("a redelivery that B183-09 ignores (state already failed) still reaches the recorder, which finishes a half-done reversal", async () => {
    const w = world()
    mockApplyRefund.mockResolvedValue({
      result: "ignored",
      refund_request_id: "pprfd_1",
    })
    const r = await deliver(w, refundEvent("evt_b6", "refund.failed"))
    expect(r.res.statusCode).toBe(200)
    expect(mockRecordFailure).toHaveBeenCalledTimes(1)
  })

  it("IR-282 M: one bank failure opens one exception: the recorder runs only after a B183-09 result that opened none, and a non-failure refund event never reaches it", async () => {
    const w = world()
    // Applied (submitted request): B183-09 opened its exception, the recorder must not run.
    await deliver(w, refundEvent("evt_m1", "refund.failed"))
    expect(mockRecordFailure).not.toHaveBeenCalled()
    // Failed after succeeded: B183-09 is told the recorder follows (it opens none itself).
    mockApplyRefund.mockResolvedValue({
      result: "failed_after_succeeded",
      refund_request_id: "pprfd_1",
    })
    await deliver(w, refundEvent("evt_m2", "refund.failed"))
    expect(mockApplyRefund).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ recorder_follows: true })
    )
    expect(mockRecordFailure).toHaveBeenCalledTimes(1)
    // A succeeded charge.refund.updated is not a failure: no recorder, no suppression.
    await deliver(w, refundEvent("evt_m3", "charge.refund.updated"))
    expect(mockApplyRefund).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ recorder_follows: false })
    )
    expect(mockRecordFailure).toHaveBeenCalledTimes(1)
  })

  it.each(["refund.failed", "charge.refund.updated"])(
    "DEC PR197-livemode: a live-mode %s reporting a failed refund goes to the failure recorder, never dropped, never applied by B183-09",
    async (type) => {
      const w = world()
      const ev = refundEvent("evt_live1", type) as any
      ev.livemode = true
      ev.data.object.status = "failed"
      const r = await deliver(w, ev)
      expect(r.res.statusCode).toBe(200)
      expect(r.next).not.toHaveBeenCalled()
      expect(mockApplyRefund).not.toHaveBeenCalled()
      expect(mockRecordFailure).toHaveBeenCalledTimes(1)
      // Fail closed: a recorder error answers 500 so Stripe redelivers.
      mockRecordFailure.mockRejectedValue(new Error("db down"))
      ev.id = "evt_live2"
      const bad = await deliver(w, ev)
      expect(bad.res.statusCode).toBe(500)
    }
  )

  it("a live-mode charge.refund.updated that reports no failure is acknowledged 200 (as before), nothing recorded or applied", async () => {
    const w = world()
    const ev = refundEvent("evt_live3", "charge.refund.updated") as any
    ev.livemode = true
    const r = await deliver(w, ev)
    expect(r.res.statusCode).toBe(200)
    expect(mockApplyRefund).not.toHaveBeenCalled()
    expect(mockRecordFailure).not.toHaveBeenCalled()
  })

  it("a refund booked succeeded that Stripe reports failed: B183-09 escalates and the B134-09 recorder reverses it; a recorder error answers 500", async () => {
    const w = world()
    mockApplyRefund.mockResolvedValue({
      result: "failed_after_succeeded",
      refund_request_id: "pprfd_1",
    })
    const ok = await deliver(w, refundEvent("evt_b4", "refund.failed"))
    expect(ok.res.statusCode).toBe(200)
    expect(mockApplyRefund).toHaveBeenCalledTimes(1)
    expect(mockRecordFailure).toHaveBeenCalledTimes(1)
    expect(mockApplyRefund).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recorder_follows: true })
    )
    mockRecordFailure.mockRejectedValue(new Error("db down"))
    const bad = await deliver(w, refundEvent("evt_b5", "refund.failed"))
    expect(bad.res.statusCode).toBe(500)
  })

  it("payment_intent.payment_failed is never treated as a capture (no session lookup, no binding check)", async () => {
    const w = world()
    const r = await deliver(
      w,
      intentEvent("evt_b1", "payment_intent.payment_failed")
    )
    expect(r.next).toHaveBeenCalledTimes(1)
    expect(w.query.graph).not.toHaveBeenCalled()
  })

  it("out of order: refund.failed and charge.refund.updated before the capture do not block it", async () => {
    const w = world()
    await deliver(w, refundEvent("evt_d1", "refund.failed"))
    await deliver(w, refundEvent("evt_d2", "charge.refund.updated"))
    await deliver(w, intentEvent("evt_d3", "payment_intent.succeeded"))
    const cap = await deliver(
      w,
      checkout("evt_d4", "checkout.session.completed")
    )
    expect(cap.next).toHaveBeenCalledTimes(1)
    expect(w.query.graph).toHaveBeenCalledTimes(1)
    expect(mockApplyRefund).toHaveBeenCalledTimes(2)
  })
})

describe("B183-09: refund events are applied once per delivery id", () => {
  it.each(["refund.failed", "charge.refund.updated"])(
    "%s: applied once with the mapped refund, replay does not apply again",
    async (type) => {
      const w = world()
      const first = await deliver(w, refundEvent("evt_r1", type))
      expect(first.res.statusCode).toBe(200)
      expect(first.next).not.toHaveBeenCalled()
      expect(mockApplyRefund).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: "refund",
          event_type: type,
          refund_id: "re_test_1",
          payment_intent_id: "pi_test_1",
          amount_minor: 1000,
          currency: "eur",
        })
      )
      const again = await deliver(w, refundEvent("evt_r1", type))
      expect(again.res.body).toEqual({ received: true, duplicate: true })
      expect(mockApplyRefund).toHaveBeenCalledTimes(1)
    }
  )

  it("a read or write failure answers 500 and releases the claim so the retry applies it", async () => {
    const w = world()
    mockApplyRefund.mockRejectedValueOnce(new Error("db down"))
    const failed = await deliver(w, refundEvent("evt_r2", "refund.failed"))
    expect(failed.res.statusCode).toBe(500)
    expect(w.orderAccess.releaseStripeEvent).toHaveBeenCalledWith("evt_r2")
    const retry = await deliver(w, refundEvent("evt_r2", "refund.failed"))
    expect(retry.res.statusCode).toBe(200)
    expect(mockApplyRefund).toHaveBeenCalledTimes(2)
  })

  it("a definite refusal (coded error) answers 200 and keeps the claim", async () => {
    const w = world()
    mockApplyRefund.mockRejectedValueOnce(
      new PostPurchaseError("invalid_state", 409, "x")
    )
    const r = await deliver(w, refundEvent("evt_r3", "refund.failed"))
    expect(r.res.statusCode).toBe(200)
    expect(w.orderAccess.releaseStripeEvent).not.toHaveBeenCalled()
  })

  it("a livemode or malformed refund event is accepted 200 and not applied", async () => {
    const w = world()
    const live = refundEvent("evt_r4", "refund.failed") as any
    live.livemode = true
    expect((await deliver(w, live)).res.statusCode).toBe(200)
    const bad = refundEvent("evt_r5", "charge.refund.updated") as any
    bad.data.object.amount = 10.5
    expect((await deliver(w, bad)).res.statusCode).toBe(200)
    expect(mockApplyRefund).not.toHaveBeenCalled()
  })

  it("log lines carry ids and the result only, never the amount or metadata", async () => {
    const w = world()
    await deliver(w, refundEvent("evt_r6", "refund.failed"))
    const lines = [...w.logger.info.mock.calls, ...w.logger.warn.mock.calls]
      .flat()
      .join("\n")
    expect(lines).toContain("refund.webhook")
    expect(lines).toContain("result=applied")
    expect(lines).not.toContain("1000")
  })
})

describe("dispute events are booked once per delivery id", () => {
  it.each([
    "charge.dispute.created",
    "charge.dispute.closed",
    "charge.dispute.funds_withdrawn",
    "charge.dispute.funds_reinstated",
  ])(
    "%s: booked once, replay does not book again, never reaches Medusa",
    async (type) => {
      const w = world()
      const first = await deliver(w, disputeEvent("evt_e1", type))
      expect(first.res.statusCode).toBe(200)
      expect(first.next).not.toHaveBeenCalled()
      const again = await deliver(w, disputeEvent("evt_e1", type))
      expect(again.res.body).toEqual({ received: true, duplicate: true })
      expect(mockRecordDispute).toHaveBeenCalledTimes(1)
    }
  )

  it("a ledger failure answers 500 and releases the claim so the retry books it", async () => {
    const w = world()
    mockRecordDispute.mockRejectedValueOnce(new Error("db down"))
    const failed = await deliver(
      w,
      disputeEvent("evt_f1", "charge.dispute.created")
    )
    expect(failed.res.statusCode).toBe(500)
    expect(w.orderAccess.releaseStripeEvent).toHaveBeenCalledWith("evt_f1")
    const retry = await deliver(
      w,
      disputeEvent("evt_f1", "charge.dispute.created")
    )
    expect(retry.res.statusCode).toBe(200)
    expect(mockRecordDispute).toHaveBeenCalledTimes(2)
  })

  it("an invalid or livemode dispute is accepted 200 and not booked", async () => {
    const w = world()
    const live = disputeEvent("evt_g1", "charge.dispute.created") as any
    live.livemode = true
    const r = await deliver(w, live)
    expect(r.res.statusCode).toBe(200)
    expect(mockRecordDispute).not.toHaveBeenCalled()
  })
})

describe("signature and dedupe failures", () => {
  it("a bad signature is 400, claims nothing, reaches nothing", async () => {
    const w = world()
    const r = await deliver(w, refundEvent("evt_h1", "refund.failed"), {
      badSignature: true,
    })
    expect(r.res.statusCode).toBe(400)
    expect(r.res.body).toMatchObject({ code: "invalid_signature" })
    expect(w.orderAccess.claimStripeEvent).not.toHaveBeenCalled()
    expect(r.next).not.toHaveBeenCalled()
    expect(mockRecordDispute).not.toHaveBeenCalled()
  })

  it("an event id of the wrong shape is 400 before any claim", async () => {
    const w = world()
    const r = await deliver(w, refundEvent("not_an_event_id", "refund.failed"))
    expect(r.res.statusCode).toBe(400)
    expect(w.orderAccess.claimStripeEvent).not.toHaveBeenCalled()
  })

  it("when the idempotency store is down the answer is 500 and nothing proceeds", async () => {
    const w = world()
    w.orderAccess.claimStripeEvent.mockRejectedValueOnce(new Error("down"))
    const r = await deliver(w, refundEvent("evt_i1", "refund.failed"))
    expect(r.res.statusCode).toBe(500)
    expect(r.next).not.toHaveBeenCalled()
  })
})
