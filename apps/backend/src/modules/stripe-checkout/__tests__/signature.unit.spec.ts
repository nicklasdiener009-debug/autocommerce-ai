import Stripe from "stripe"
import {
  WebhookSignatureError,
  verifyStripeEvent,
  WORKER_TOLERANCE_SECONDS,
} from "../signature"
import StripeCheckoutProviderService from "../service"

const secret = "whsec_unit_test_fixture"
const session = {
  id: "cs_test_1",
  object: "checkout.session",
  mode: "payment",
  status: "complete",
  payment_status: "paid",
  currency: "eur",
  amount_total: 1295,
  livemode: false,
  metadata: {
    session_id: "payses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    amount_cents: "1295",
    order_ref: "r",
  },
}
const payload = JSON.stringify({
  id: "evt_unit_1",
  object: "event",
  type: "checkout.session.completed",
  livemode: false,
  data: { object: session },
})
const header = (timestamp?: number, s = secret) =>
  Stripe.webhooks.generateTestHeaderString({ payload, secret: s, timestamp })

describe("verifyStripeEvent", () => {
  it("accepts a valid signature", () => {
    expect(verifyStripeEvent(payload, header(), secret).id).toBe("evt_unit_1")
    expect(verifyStripeEvent(Buffer.from(payload), header(), secret).id).toBe(
      "evt_unit_1"
    )
  })

  it.each([
    [
      "wrong secret",
      () =>
        verifyStripeEvent(payload, header(undefined, "whsec_other"), secret),
    ],
    ["missing header", () => verifyStripeEvent(payload, undefined, secret)],
    [
      "repeated header",
      () => verifyStripeEvent(payload, [header(), header()], secret),
    ],
    [
      "no secret configured",
      () => verifyStripeEvent(payload, header(), undefined),
    ],
    ["missing body", () => verifyStripeEvent(undefined, header(), secret)],
    [
      "tampered body",
      () => verifyStripeEvent(payload.replace("1295", "1"), header(), secret),
    ],
    [
      "older than 300 s at ingress",
      () =>
        verifyStripeEvent(
          payload,
          header(Math.floor(Date.now() / 1000) - 400),
          secret
        ),
    ],
  ])("rejects: %s", (_name, fn) => {
    expect(fn).toThrow(/signature check failed/)
  })

  it("never puts the payload into the error message", () => {
    try {
      verifyStripeEvent(payload, "t=1,v1=bad", secret)
    } catch (e) {
      expect(e).toBeInstanceOf(WebhookSignatureError)
      expect(String(e)).not.toContain("payses_")
    }
  })
})

describe("provider.getWebhookActionAndData (worker re-check, 3600 s tolerance)", () => {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const provider = new StripeCheckoutProviderService({ logger } as never, {
    webhookSecret: secret,
  })
  const call = (ts?: number) =>
    provider.getWebhookActionAndData({
      data: {},
      rawData: Buffer.from(payload),
      headers: { "stripe-signature": header(ts) },
    })

  it("a delayed retry within 3,600 s is still processed", async () => {
    const res = await call(Math.floor(Date.now() / 1000) - 1800)
    expect(res).toEqual({
      action: "captured",
      data: {
        session_id: "payses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        amount: "12.95",
      },
    })
  })

  it("beyond 3,600 s it is not supported", async () => {
    const res = await call(
      Math.floor(Date.now() / 1000) - WORKER_TOLERANCE_SECONDS - 60
    )
    expect(res.action).toBe("not_supported")
  })

  it("logs identifiers only", async () => {
    await call()
    const all = [...logger.info.mock.calls, ...logger.warn.mock.calls]
      .flat()
      .join("\n")
    expect(all).toContain("evt_unit_1")
    expect(all).not.toContain(secret)
    expect(all).not.toContain("1295")
  })
})

describe("provider guards", () => {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  it("refundPayment throws and logs payment.refund_required", async () => {
    const provider = new StripeCheckoutProviderService({ logger } as never, {})
    await expect(
      provider.refundPayment({
        amount: 1,
        data: { session_id: "payses_x" },
      } as never)
    ).rejects.toThrow(/not automated/)
    expect(logger.warn.mock.calls.flat().join(" ")).toContain(
      "payment.refund_required"
    )
  })

  it("initiatePayment refuses sessions not created by the start route", async () => {
    const provider = new StripeCheckoutProviderService({ logger } as never, {
      apiKey: "sk_test_unit",
      storefrontUrl: "http://localhost:8000",
    })
    await expect(
      provider.initiatePayment({
        amount: 10,
        currency_code: "eur",
        data: { session_id: "payses_x" },
      } as never)
    ).rejects.toThrow(/start route/)
    await expect(
      provider.initiatePayment({
        amount: 10,
        currency_code: "usd",
        data: {},
      } as never)
    ).rejects.toThrow(/EUR/)
  })

  it("validateOptions refuses a live key", () => {
    expect(() =>
      StripeCheckoutProviderService.validateOptions({ apiKey: "sk_live_x" })
    ).toThrow(/TEST mode/)
  })
})
