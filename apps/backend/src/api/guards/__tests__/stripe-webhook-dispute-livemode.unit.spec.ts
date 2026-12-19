import Stripe from "stripe"
import { stripeWebhookGuard } from "../stripe-webhook"

/**
 * B163-04 (B139-01 / IR-W2-152 M1 kept next to the B157-02 ledger booking):
 * a live-mode dispute answers 503 so Stripe redelivers, books nothing and
 * releases the event claim; a test-mode dispute still reaches the ledger path.
 */
const SECRET = "whsec_" + "unit_dispute_livemode"

function setup(event: Record<string, unknown>) {
  const payload = JSON.stringify(event)
  const header = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: SECRET,
  })
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const orderAccess = {
    claimStripeEvent: jest.fn(async () => true),
    releaseStripeEvent: jest.fn(async () => undefined),
  }
  const finish: Array<() => void> = []
  const res: any = {
    statusCode: 200,
    body: undefined,
    status(c: number) {
      this.statusCode = c
      return this
    },
    json(b: unknown) {
      this.body = b
      finish.forEach((f) => f())
      return this
    },
    on(ev: string, f: () => void) {
      if (ev === "finish") finish.push(f)
    },
  }
  const resolve = jest.fn((key: string) => {
    if (key === "logger") return logger
    if (/order[_-]?access/i.test(key)) return orderAccess
    throw new Error(`unexpected resolve ${key}`)
  })
  const req: any = {
    rawBody: Buffer.from(payload),
    headers: { "stripe-signature": header },
    scope: { resolve },
  }
  return { req, res, orderAccess, resolve }
}

const disputeEvent = (livemode: boolean) => ({
  id: "evt_dispute_live_1",
  object: "event",
  type: "charge.dispute.created",
  livemode,
  data: {
    object: {
      id: "dp_unit_1",
      object: "dispute",
      livemode,
      amount: 1000,
      currency: "eur",
      status: "needs_response",
      payment_intent: "pi_unit_1",
    },
  },
})

describe("stripe webhook guard: live-mode disputes", () => {
  const prev = process.env.STRIPE_WEBHOOK_SECRET
  beforeAll(() => {
    process.env.STRIPE_WEBHOOK_SECRET = SECRET
  })
  afterAll(() => {
    process.env.STRIPE_WEBHOOK_SECRET = prev
  })

  it("answers 503 live_not_enabled and releases the claim (never ack-and-drop)", async () => {
    const { req, res, orderAccess, resolve } = setup(disputeEvent(true))
    await stripeWebhookGuard(req, res, jest.fn())
    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({
      code: "live_not_enabled",
      message: "Try again later",
    })
    expect(orderAccess.claimStripeEvent).toHaveBeenCalledTimes(1)
    expect(orderAccess.releaseStripeEvent).toHaveBeenCalledWith(
      "evt_dispute_live_1"
    )
    // Nothing but the logger and the dedupe store was touched: no ledger write.
    const keys = resolve.mock.calls.map((c) => c[0])
    expect(keys.every((k) => k === "logger" || /order[_-]?access/i.test(k))).toBe(true)
  })

  it("a test-mode dispute is not refused by the live-mode branch", async () => {
    const { req, res } = setup(disputeEvent(false))
    await stripeWebhookGuard(req, res, jest.fn())
    expect(res.statusCode).not.toBe(503)
  })
})
