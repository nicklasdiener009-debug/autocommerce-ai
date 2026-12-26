import Stripe from "stripe"

/**
 * PR 132 x main merge: the guard verifies with real signatures against BOTH
 * webhook secrets (B138-02 rotation) and still routes refund events to the
 * B183-09 handler and disputes to the ledger (B157-02). Losing either side of
 * the merge fails here. Fake secrets are built by concatenation.
 */
const mockApplyRefund = jest.fn()
const mockRecordFailure = jest.fn()
jest.mock("../../../workflows/post-purchase/flows", () => ({
  applyStripeRefundEvent: (...a: unknown[]) => mockApplyRefund(...a),
  handleProviderRefundFailure: (...a: unknown[]) => mockRecordFailure(...a),
}))
const mockRecordDispute = jest.fn()
jest.mock("../../../workflows/finance/disputes", () => ({
  recordStripeDispute: (...a: unknown[]) => mockRecordDispute(...a),
}))

import { stripeWebhookGuard } from "../stripe-webhook"

const OLD = "whsec_" + "old".repeat(8)
const NEW = "whsec_" + "new".repeat(8)
const STRANGER = "whsec_" + "x".repeat(24)

const refundFailed = {
  id: "evt_rot_refund",
  object: "event",
  type: "refund.failed",
  livemode: false,
  data: {
    object: {
      id: "re_test_1",
      object: "refund",
      amount: 500,
      currency: "eur",
      status: "failed",
      charge: "ch_test_1",
      payment_intent: "pi_test_1",
      metadata: { refund_request_id: "pprfd_1" },
    },
  },
}
const disputeCreated = {
  id: "evt_rot_dispute",
  object: "event",
  type: "charge.dispute.created",
  livemode: false,
  data: {
    object: {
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
    },
  },
}

async function deliver(event: unknown, secret: string) {
  const payload = JSON.stringify(event)
  const claim = jest.fn(async () => true)
  const res: any = { statusCode: 200, on: jest.fn() }
  res.status = (c: number) => ((res.statusCode = c), res)
  res.json = (b: unknown) => ((res.body = b), res)
  const next = jest.fn()
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const req: any = {
    headers: {
      "stripe-signature": Stripe.webhooks.generateTestHeaderString({
        payload,
        secret,
      }),
    },
    rawBody: Buffer.from(payload),
    scope: {
      resolve: (k: string) =>
        /logger/i.test(k)
          ? logger
          : { claimStripeEvent: claim, releaseStripeEvent: jest.fn() },
    },
  }
  await stripeWebhookGuard(req, res, next)
  return { res, next, claim }
}

const saved = { ...process.env }
beforeEach(() => {
  mockApplyRefund
    .mockReset()
    .mockResolvedValue({ result: "applied", refund_request_id: "pprfd_1" })
  mockRecordFailure.mockReset().mockResolvedValue({ handled: true })
  mockRecordDispute.mockReset().mockResolvedValue(undefined)
  delete process.env.STRIPE_LIVE_SECRET_KEY
  process.env.STRIPE_WEBHOOK_SECRET = NEW
  process.env.STRIPE_WEBHOOK_SECRET_PREVIOUS = OLD
})
afterAll(() => {
  process.env = saved
})

describe("webhook secret rotation on the guard", () => {
  it.each([
    ["current", NEW],
    ["previous", OLD],
  ])(
    "refund.failed signed with the %s secret is applied by B183-09",
    async (_n, secret) => {
      const { res, next } = await deliver(refundFailed, secret)
      expect(res.statusCode).toBe(200)
      expect(mockApplyRefund).toHaveBeenCalledTimes(1)
      expect(mockApplyRefund.mock.calls[0][1]).toMatchObject({
        refund_id: "re_test_1",
        recorder_follows: true,
      })
      expect(mockRecordFailure).not.toHaveBeenCalled()
      expect(next).not.toHaveBeenCalled()
    }
  )

  it("a dispute signed with the previous secret is booked once", async () => {
    const { res, next } = await deliver(disputeCreated, OLD)
    expect(res.statusCode).toBe(200)
    expect(mockRecordDispute).toHaveBeenCalledTimes(1)
    expect(next).not.toHaveBeenCalled()
  })

  it("the old secret stops working once the previous slot is unset; a stranger never works", async () => {
    expect((await deliver(refundFailed, STRANGER)).res.statusCode).toBe(400)
    delete process.env.STRIPE_WEBHOOK_SECRET_PREVIOUS
    const { res, claim } = await deliver(refundFailed, OLD)
    expect(res.statusCode).toBe(400)
    expect(claim).not.toHaveBeenCalled()
    expect(mockApplyRefund).not.toHaveBeenCalled()
  })
})
