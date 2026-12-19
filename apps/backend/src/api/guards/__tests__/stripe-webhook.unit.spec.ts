/**
 * B134-05 (a): Stripe webhook replay and out-of-order delivery against the
 * synchronous guard, with Stripe mocked (no network, no real signature).
 */
const mockVerify = jest.fn()
jest.mock("../../../modules/stripe-checkout/signature", () => ({
  verifyStripeEvent: (...a: unknown[]) => mockVerify(...a),
  verifyStripeEventAny: (...a: unknown[]) => mockVerify(...a),
}))
const mockVerifyBinding = jest.fn()
const mockFlag = jest.fn()
jest.mock("../../../lib/checkout/cart-binding", () => ({
  verifyBinding: (...a: unknown[]) => mockVerifyBinding(...a),
  flagAttention: (...a: unknown[]) => mockFlag(...a),
}))

import { stripeWebhookGuard } from "../stripe-webhook"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../lib/checkout/constants"

const SESSION = {
  id: "payses_1",
  provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
  amount: 25.9,
  currency_code: "eur",
  data: { cart_id: "cart_1" },
}

function session(over: Record<string, unknown> = {}) {
  return {
    id: "cs_test_1",
    object: "checkout.session",
    mode: "payment",
    status: "complete",
    payment_status: "paid",
    currency: "eur",
    amount_total: 2590,
    livemode: false,
    client_reference_id: "ref",
    metadata: {
      session_id: "payses_1",
      amount_cents: "2590",
      order_ref: "ref",
    },
    payment_intent: null,
    ...over,
  }
}
const ev = (id: string, type: string, obj: Record<string, unknown> = {}) => ({
  id,
  type,
  livemode: false,
  data: { object: session(obj) },
})

function world(sessions = [SESSION]) {
  const claimed = new Set<string>()
  const orderAccess = {
    // Atomic like the unique insert: the first caller wins.
    claimStripeEvent: jest.fn(async (id: string) => {
      if (claimed.has(id)) return false
      claimed.add(id)
      return true
    }),
    releaseStripeEvent: jest.fn(async (id: string) => void claimed.delete(id)),
  }
  const query = { graph: jest.fn(async () => ({ data: sessions })) }
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const registry: Record<string, unknown> = {
    logger,
    query,
    order_access: orderAccess,
  }
  return { orderAccess, query, logger, claimed, registry }
}

async function deliver(w: ReturnType<typeof world>, event: any) {
  mockVerify.mockReturnValue(event)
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
        if (k in w.registry) return w.registry[k]
        if (/order.?access/i.test(k)) return w.registry.order_access
        if (/query/i.test(k)) return w.registry.query
        if (/logger/i.test(k)) return w.registry.logger
        return undefined
      },
    },
  }
  await stripeWebhookGuard(req, res, next)
  return { res, next }
}

beforeEach(() => {
  mockVerify.mockReset()
  mockVerifyBinding.mockReset().mockResolvedValue({ ok: true })
  mockFlag.mockReset()
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_" + "test"
})

describe("duplicate delivery", () => {
  it("a replayed capture is answered 200 duplicate and never reaches the event bus", async () => {
    const w = world()
    const first = await deliver(w, ev("evt_1", "checkout.session.completed"))
    expect(first.next).toHaveBeenCalledTimes(1)
    const again = await deliver(w, ev("evt_1", "checkout.session.completed"))
    expect(again.res.statusCode).toBe(200)
    expect(again.res.body).toEqual({ received: true, duplicate: true })
    expect(again.next).not.toHaveBeenCalled()
  })

  it("concurrent identical deliveries: exactly one proceeds", async () => {
    const w = world()
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        deliver(w, ev("evt_2", "checkout.session.completed"))
      )
    )
    expect(results.filter((r) => r.next.mock.calls.length === 1)).toHaveLength(
      1
    )
  })

  it("a downstream failure releases the claim so Stripe's retry is processed", async () => {
    const w = world([])
    mockVerify.mockReturnValue(ev("evt_3", "checkout.session.completed"))
    const failing = await deliver(w, ev("evt_3", "checkout.session.expired"))
    failing.res.status(500).json({})
    expect(w.orderAccess.releaseStripeEvent).toHaveBeenCalledWith("evt_3")
    const retry = await deliver(w, ev("evt_3", "checkout.session.expired"))
    expect(retry.next).toHaveBeenCalledTimes(1)
  })
})

describe("out-of-order delivery", () => {
  it("a late failed/expired event after the capture is passed on untouched (no lookup, order logic decides)", async () => {
    const w = world()
    await deliver(w, ev("evt_10", "checkout.session.completed"))
    w.query.graph.mockClear()
    const late = await deliver(
      w,
      ev("evt_11", "checkout.session.expired", {
        status: "expired",
        payment_status: "unpaid",
      })
    )
    expect(late.next).toHaveBeenCalledTimes(1)
    expect(w.query.graph).not.toHaveBeenCalled()
  })

  it("a refund event before the capture is claimed once, not treated as a capture, and does not touch the session", async () => {
    const w = world()
    const refund = await deliver(w, {
      id: "evt_20",
      type: "charge.refunded",
      livemode: false,
      data: { object: { id: "ch_1", object: "charge", amount_refunded: 2590 } },
    })
    expect(refund.next).toHaveBeenCalledTimes(1)
    expect(w.query.graph).not.toHaveBeenCalled()
    expect(mockVerifyBinding).not.toHaveBeenCalled()
    const cap = await deliver(w, ev("evt_21", "checkout.session.completed"))
    expect(cap.next).toHaveBeenCalledTimes(1)
    expect(w.query.graph).toHaveBeenCalledTimes(1)
  })

  it("the capture after a failed event for the same session is still processed", async () => {
    const w = world()
    await deliver(
      w,
      ev("evt_30", "checkout.session.async_payment_failed", {
        payment_status: "unpaid",
      })
    )
    const cap = await deliver(
      w,
      ev("evt_31", "checkout.session.async_payment_succeeded")
    )
    expect(cap.next).toHaveBeenCalledTimes(1)
  })

  it("a capture whose payment session is gone is logged orphaned and not passed on", async () => {
    const w = world([])
    const r = await deliver(w, ev("evt_40", "checkout.session.completed"))
    expect(r.next).not.toHaveBeenCalled()
    expect(r.res.statusCode).toBe(200)
  })

  it("a livemode event is never captured: passed on as not supported, no lookup", async () => {
    const w = world()
    const r = await deliver(
      w,
      ev("evt_50", "checkout.session.completed", { livemode: true })
    )
    expect(w.query.graph).not.toHaveBeenCalled()
    expect(r.next).toHaveBeenCalledTimes(1)
  })
})
