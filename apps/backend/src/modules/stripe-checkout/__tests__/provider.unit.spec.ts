import Stripe from "stripe"
import { PaymentActions, PaymentSessionStatus } from "@medusajs/framework/utils"
import StripeCheckoutProviderService from "../service"
import { createStripeClient, stripeOptionsFromEnv } from "../client"
import { checkoutPaidAtMs, createCheckoutSessionLookup } from "../public"
import {
  isPaymentPendingError,
  PAYMENT_PENDING_CODE,
  PAYMENT_PENDING_MESSAGE,
  paymentInFlight,
  paymentPendingError,
} from "../errors"

/**
 * R-032: the provider's error and fallback branches with a fake Stripe client:
 * Stripe unreachable, malformed or unexpected Stripe data, amount, currency
 * and livemode mismatches. Real Stripe is covered by the CI E2E job only.
 */

const SESSION_ID = "payses_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const CART_ID = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const ORDER_REF = "AbCdEfGhIjKlMnOpQrStUv"
const CS_ID = "cs_test_unit1"

const unreachable = () =>
  Object.assign(new Error("connect ECONNREFUSED"), {
    type: "StripeConnectionError",
  })

/** A Checkout Session as Stripe returns it, bound to SESSION_ID and 1295. */
function cs(over: Record<string, unknown> = {}) {
  return {
    id: CS_ID,
    object: "checkout.session",
    mode: "payment",
    status: "open",
    payment_status: "unpaid",
    currency: "eur",
    amount_total: 1295,
    livemode: false,
    client_reference_id: ORDER_REF,
    metadata: {
      session_id: SESSION_ID,
      amount_cents: "1295",
      order_ref: ORDER_REF,
    },
    payment_intent: null as unknown,
    url: "https://checkout.example/1",
    expires_at: 2_000_000_000,
    ...over,
  }
}

type Fake = {
  create: jest.Mock
  retrieve: jest.Mock
  expire: jest.Mock
}

function fakeStripe(): Fake {
  return {
    create: jest.fn(async () => cs()),
    retrieve: jest.fn(async () => cs()),
    expire: jest.fn(async () => cs({ status: "expired" })),
  }
}

function logger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
}

class TestProvider extends StripeCheckoutProviderService {
  constructor(
    private readonly fake: Fake,
    readonly log = logger(),
    options: Record<string, unknown> = {
      storefrontUrl: "https://shop.example/",
      webhookSecret: "whsec_unit_provider",
    }
  ) {
    super({ logger: log } as never, options as never)
  }
  protected client() {
    const { create, retrieve, expire } = this.fake
    return { checkout: { sessions: { create, retrieve, expire } } } as never
  }
}

const logged = (l: ReturnType<typeof logger>) =>
  [...l.info.mock.calls, ...l.warn.mock.calls].flat().join("\n")

const startData = (over: Record<string, unknown> = {}) => ({
  session_id: SESSION_ID,
  cart_id: CART_ID,
  order_ref: ORDER_REF,
  locale: "nl",
  email: "buyer@example.com",
  ...over,
})

const storedData = (over: Record<string, unknown> = {}) => ({
  session_id: SESSION_ID,
  order_ref: ORDER_REF,
  locale: "nl",
  checkout_session_id: CS_ID,
  amount_cents: 1295,
  ...over,
})

describe("provider options and configuration", () => {
  it("validateOptions: http(s) storefront only", () => {
    expect(() =>
      StripeCheckoutProviderService.validateOptions({
        storefrontUrl: "javascript:alert(1)",
      })
    ).toThrow(/http\(s\)/)
    expect(() =>
      StripeCheckoutProviderService.validateOptions({ storefrontUrl: "x" })
    ).toThrow()
    expect(() =>
      StripeCheckoutProviderService.validateOptions({
        apiKey: "sk_test_unit",
        storefrontUrl: "https://shop.example",
      })
    ).not.toThrow()
  })

  it("refuses to create sessions without a key or a storefront URL", async () => {
    const log = logger()
    const input = {
      amount: 12.95,
      currency_code: "EUR",
      data: startData(),
    } as never
    const noKey = new StripeCheckoutProviderService({ logger: log } as never, {
      storefrontUrl: "https://shop.example",
    })
    await expect(noKey.initiatePayment(input)).rejects.toThrow(
      /STRIPE_TEST_SECRET_KEY missing/
    )
    const noUrl = new StripeCheckoutProviderService({ logger: log } as never, {
      apiKey: "sk_test_unit",
    })
    await expect(noUrl.initiatePayment(input)).rejects.toThrow(
      /STOREFRONT_URL missing/
    )
  })

  it("stripeOptionsFromEnv: fixture endpoint only in tests and on localhost", () => {
    const env = {
      NODE_ENV: "test",
      STRIPE_TEST_SECRET_KEY: "sk_test_unit",
      STRIPE_FIXTURE_API_URL: "https://localhost:4242",
    }
    expect(stripeOptionsFromEnv(env).apiEndpoint).toEqual({
      host: "localhost",
      port: 4242,
      protocol: "https",
    })
    expect(
      stripeOptionsFromEnv({
        ...env,
        NODE_ENV: "production",
        CHECKOUT_RETURN_SECRET: "r".repeat(32),
      }).apiEndpoint
    ).toBeUndefined()
    expect(() =>
      stripeOptionsFromEnv({
        ...env,
        STRIPE_FIXTURE_API_URL: "http://api.stripe.example:80",
      })
    ).toThrow(/localhost/)
    expect(() =>
      stripeOptionsFromEnv({ STRIPE_TEST_SECRET_KEY: "sk_live_x" })
    ).toThrow(/TEST mode/)
    expect(stripeOptionsFromEnv({})).toEqual({
      apiKey: undefined,
      webhookSecret: undefined,
      storefrontUrl: undefined,
      apiEndpoint: undefined,
    })
  })

  it("createStripeClient: none without a key, one cached client per key", () => {
    expect(createStripeClient({})).toBeNull()
    const a = createStripeClient({ apiKey: "sk_test_cache" })
    expect(a).toBe(createStripeClient({ apiKey: "sk_test_cache" }))
    expect(a).not.toBe(createStripeClient({ apiKey: "sk_test_other" }))
    expect(() => createStripeClient({ apiKey: "rk_live_x" })).toThrow()
  })
})

describe("initiatePayment", () => {
  it("B119-10 (IR-W2-101 H1): a live key never reaches checkout.sessions.create", async () => {
    const fake = fakeStripe()
    const p = new TestProvider(fake)
    // A live key that slipped past construction (e.g. policy changed after
    // boot): the per-call check must refuse before any Stripe request.
    const live = "sk_" + "live_" + "unit_FAKE_VALUE"
    ;(p as unknown as { options_: Record<string, unknown> }).options_ = {
      storefrontUrl: "https://shop.example/",
      webhookSecret: "whsec_unit_provider",
      apiKey: live,
    }
    const saved = { ...process.env }
    Object.assign(process.env, {
      AC_ALLOW_LIVE_PAYMENTS: "true",
      AC_LIVE_PAYMENT_STORES: "acstore_1",
      NODE_ENV: "production",
      AC_ENVIRONMENT: "production",
    })
    try {
      await expect(
        p.initiatePayment({
          amount: "12.95",
          currency_code: "EUR",
          data: startData(),
        } as never)
      ).rejects.toThrow(/live_paths_not_ready/)
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in saved)) delete process.env[k]
      }
      Object.assign(process.env, saved)
    }
    expect(fake.create).not.toHaveBeenCalled()
  })

  it("B119-10 (IR-W2-101 I-1): client() re-checks the key before any Stripe call", () => {
    const p = new StripeCheckoutProviderService(
      { logger: logger() } as never,
      {
        apiKey: "sk_test_unit",
        storefrontUrl: "https://shop.example/",
      } as never
    )
    expect(() => (p as unknown as { client(): unknown }).client()).not.toThrow()
    ;(p as unknown as { options_: Record<string, unknown> }).options_ = {
      apiKey: "rk_" + "live_" + "unit_FAKE_VALUE",
    }
    expect(() => (p as unknown as { client(): unknown }).client()).toThrow(
      /TEST mode only/
    )
  })

  it("creates a TEST-mode EUR session bound to session and amount", async () => {
    const fake = fakeStripe()
    const p = new TestProvider(fake)
    const out = await p.initiatePayment({
      amount: "12.95",
      currency_code: "EUR",
      data: startData(),
    } as never)
    const [params, opts] = fake.create.mock.calls[0]
    expect(params).toMatchObject({
      mode: "payment",
      currency: "eur",
      customer_email: "buyer@example.com",
      client_reference_id: ORDER_REF,
      metadata: { session_id: SESSION_ID, amount_cents: "1295" },
      success_url: `https://shop.example/nl/checkout/return?ref=${ORDER_REF}`,
    })
    expect(opts).toEqual({ idempotencyKey: `ac-checkout:${SESSION_ID}:1295` })
    expect(out.id).toBe(CS_ID)
    expect(out.data).toMatchObject({ cart_id: CART_ID, amount_cents: 1295 })
    expect(out.data?.email).toBeUndefined()
  })

  it("leaves out customer_email when the cart has none; falls back on expires_at", async () => {
    const fake = fakeStripe()
    fake.create.mockResolvedValueOnce(cs({ expires_at: null }))
    const p = new TestProvider(fake)
    const out = await p.initiatePayment({
      amount: 1,
      currency_code: "eur",
      data: startData({ email: 42, locale: "de" }),
    } as never)
    expect(fake.create.mock.calls[0][0].customer_email).toBeUndefined()
    expect(fake.create.mock.calls[0][0].locale).toBe("de")
    expect(out.data?.expires_at).toBeGreaterThan(Date.now() / 1000)
  })

  it.each([
    ["an unsupported locale", { locale: "fr" }, /locale/],
    ["a malformed cart id", { cart_id: "cart_1" }, /start route/],
    ["a malformed order_ref", { order_ref: "short" }, /start route/],
    ["missing data", { session_id: undefined }, /start route/],
  ])("refuses %s before calling Stripe", async (_n, over, msg) => {
    const fake = fakeStripe()
    const p = new TestProvider(fake)
    await expect(
      p.initiatePayment({
        amount: 10,
        currency_code: "eur",
        data: startData(over),
      } as never)
    ).rejects.toThrow(msg)
    expect(fake.create).not.toHaveBeenCalled()
  })

  it.each([[0], [-5], ["abc"], [Number.NaN]])(
    "refuses the amount %p",
    async (amount) => {
      const fake = fakeStripe()
      const p = new TestProvider(fake)
      await expect(
        p.initiatePayment({
          amount,
          currency_code: "eur",
          data: startData(),
        } as never)
      ).rejects.toThrow()
      expect(fake.create).not.toHaveBeenCalled()
    }
  )

  it("refuses no data at all", async () => {
    const p = new TestProvider(fakeStripe())
    await expect(
      p.initiatePayment({ amount: 10, currency_code: "eur" } as never)
    ).rejects.toThrow(/start route/)
  })

  it("Stripe unreachable: the error propagates and nothing is logged as created", async () => {
    const fake = fakeStripe()
    fake.create.mockRejectedValueOnce(unreachable())
    const p = new TestProvider(fake)
    await expect(
      p.initiatePayment({
        amount: 10,
        currency_code: "eur",
        data: startData(),
      } as never)
    ).rejects.toThrow(/ECONNREFUSED/)
    expect(logged(p.log)).not.toContain("checkout_session.created")
  })

  it.each([
    ["a livemode session", { livemode: true }],
    ["livemode missing", { livemode: undefined }],
    ["no hosted URL", { url: null }],
  ])("refuses %s returned by Stripe", async (_n, over) => {
    const fake = fakeStripe()
    fake.create.mockResolvedValueOnce(cs(over))
    const p = new TestProvider(fake)
    await expect(
      p.initiatePayment({
        amount: 10,
        currency_code: "eur",
        data: startData(),
      } as never)
    ).rejects.toThrow(/unusable Checkout Session/)
  })
})

describe("authorizePayment / getPaymentStatus / retrievePayment", () => {
  const authorize = (
    fake: Fake,
    data: Record<string, unknown> = storedData()
  ) => new TestProvider(fake).authorizePayment({ data } as never)

  it.each([
    ["no Checkout Session id", { checkout_session_id: undefined }],
    ["a malformed id", { checkout_session_id: "cs_test_../../x" }],
    ["a non-string id", { checkout_session_id: 7 }],
  ])("refuses %s without calling Stripe", async (_n, over) => {
    const fake = fakeStripe()
    await expect(authorize(fake, storedData(over))).rejects.toThrow(
      /No Checkout Session/
    )
    expect(fake.retrieve).not.toHaveBeenCalled()
  })

  it("refuses missing data", async () => {
    const p = new TestProvider(fakeStripe())
    await expect(p.authorizePayment({} as never)).rejects.toThrow(
      /No Checkout Session/
    )
    await expect(p.getPaymentStatus({} as never)).rejects.toThrow()
    await expect(p.retrievePayment({} as never)).rejects.toThrow()
  })

  it("Stripe unreachable: authorize fails rather than guessing a status", async () => {
    const fake = fakeStripe()
    fake.retrieve.mockRejectedValue(unreachable())
    await expect(authorize(fake)).rejects.toThrow(/ECONNREFUSED/)
    const p = new TestProvider(fake)
    await expect(
      p.getPaymentStatus({ data: storedData() } as never)
    ).rejects.toThrow(/ECONNREFUSED/)
    await expect(
      p.retrievePayment({ data: storedData() } as never)
    ).rejects.toThrow(/ECONNREFUSED/)
  })

  it.each([
    [
      "paid, matching",
      { status: "complete", payment_status: "paid", payment_intent: "pi_1" },
      PaymentSessionStatus.CAPTURED,
    ],
    ["open", {}, PaymentSessionStatus.PENDING],
    ["expired", { status: "expired" }, PaymentSessionStatus.CANCELED],
    [
      "async payment failed",
      {
        status: "complete",
        payment_intent: { id: "pi_2", status: "requires_payment_method" },
      },
      PaymentSessionStatus.ERROR,
    ],
    [
      "async payment processing",
      {
        status: "complete",
        payment_intent: { id: "pi_3", status: "processing" },
      },
      PaymentSessionStatus.PENDING_AUTHORIZATION,
    ],
    [
      "no payment required",
      { status: "complete", payment_status: "no_payment_required" },
      PaymentSessionStatus.ERROR,
    ],
    ["unknown status", { status: "weird" }, PaymentSessionStatus.ERROR],
  ])("%s -> %s", async (_n, over, status) => {
    const fake = fakeStripe()
    fake.retrieve.mockResolvedValueOnce(cs(over))
    const out = await authorize(fake)
    expect(out.status).toBe(status)
    expect(fake.retrieve).toHaveBeenCalledWith(CS_ID, {
      expand: ["payment_intent"],
    })
    const pi = (over as any).payment_intent
    const piId = typeof pi === "string" ? pi : pi?.id
    expect(out.data?.payment_intent_id).toBe(piId)
  })

  it.each([
    ["amount_total differs", { amount_total: 1 }],
    ["currency differs", { currency: "usd" }],
    ["livemode session", { livemode: true }],
    ["subscription mode", { mode: "subscription" }],
    [
      "metadata amount differs",
      { metadata: { session_id: SESSION_ID, amount_cents: "1" } },
    ],
    [
      "another Medusa session",
      { metadata: { session_id: "payses_other", amount_cents: "1295" } },
    ],
    ["metadata missing", { metadata: null }],
  ])(
    "paid but %s: error and payment.amount_mismatch, never captured",
    async (_n, over) => {
      const fake = fakeStripe()
      fake.retrieve.mockResolvedValueOnce(
        cs({ status: "complete", payment_status: "paid", ...over })
      )
      const p = new TestProvider(fake)
      const out = await p.authorizePayment({ data: storedData() } as never)
      expect(out.status).toBe(PaymentSessionStatus.ERROR)
      expect(logged(p.log)).toContain("payment.amount_mismatch")
    }
  )

  it("getPaymentStatus maps the same way and keeps data", async () => {
    const fake = fakeStripe()
    fake.retrieve.mockResolvedValueOnce(
      cs({ status: "complete", payment_status: "paid" })
    )
    const data = storedData()
    const out = await new TestProvider(fake).getPaymentStatus({
      data,
    } as never)
    expect(out).toEqual({ status: PaymentSessionStatus.CAPTURED, data })
  })

  it("retrievePayment adds Stripe's status only", async () => {
    const fake = fakeStripe()
    const out = await new TestProvider(fake).retrievePayment({
      data: storedData(),
    } as never)
    expect(out.data).toMatchObject({
      stripe_status: "open",
      stripe_payment_status: "unpaid",
    })
  })

  it("capturePayment is a no-op (automatic capture)", async () => {
    const p = new TestProvider(fakeStripe())
    expect(await p.capturePayment({ data: { a: 1 } } as never)).toEqual({
      data: { a: 1 },
    })
    expect(await p.capturePayment({} as never)).toEqual({ data: {} })
  })
})

describe("deletePayment / cancelPayment (expire or refuse)", () => {
  it("nothing to expire without a Checkout Session", async () => {
    const fake = fakeStripe()
    const p = new TestProvider(fake)
    await p.deletePayment({ data: { checkout_session_id: "pi_x" } } as never)
    await p.deletePayment({} as never)
    expect(fake.retrieve).not.toHaveBeenCalled()
  })

  it("expires an open session", async () => {
    const fake = fakeStripe()
    const p = new TestProvider(fake)
    await p.deletePayment({ data: storedData() } as never)
    expect(fake.expire).toHaveBeenCalledWith(CS_ID)
    expect(logged(p.log)).toContain("checkout_session.expired_by_backend")
  })

  it("already expired: nothing to do", async () => {
    const fake = fakeStripe()
    fake.retrieve.mockResolvedValueOnce(cs({ status: "expired" }))
    await new TestProvider(fake).deletePayment({ data: storedData() } as never)
    expect(fake.expire).not.toHaveBeenCalled()
  })

  it("lost the race (expire fails, now paid): refuses with payment_pending", async () => {
    const fake = fakeStripe()
    fake.expire.mockRejectedValueOnce(new Error("session is not open"))
    fake.retrieve
      .mockResolvedValueOnce(cs())
      .mockResolvedValueOnce(cs({ status: "complete", payment_status: "paid" }))
    const p = new TestProvider(fake)
    const err = await p
      .deletePayment({ data: storedData() } as never)
      .catch((e) => e)
    expect(isPaymentPendingError(err)).toBe(true)
    expect(logged(p.log)).toContain("checkout_session.already_complete")
  })

  it("lost the race to the expiry job: fine", async () => {
    const fake = fakeStripe()
    fake.expire.mockRejectedValueOnce(new Error("session is not open"))
    fake.retrieve
      .mockResolvedValueOnce(cs())
      .mockResolvedValueOnce(cs({ status: "expired" }))
    await expect(
      new TestProvider(fake).deletePayment({ data: storedData() } as never)
    ).resolves.toEqual({ data: storedData() })
  })

  it.each([
    ["paid", { payment_status: "paid" }, true],
    ["async processing", { payment_intent: { status: "processing" } }, true],
    ["async, PaymentIntent not expanded", { payment_intent: "pi_1" }, true],
    [
      "async failed",
      { payment_intent: { status: "requires_payment_method" } },
      false,
    ],
    ["async canceled", { payment_intent: { status: "canceled" } }, false],
  ])("complete and %s: refuses=%p", async (_n, over, refuses) => {
    const fake = fakeStripe()
    fake.retrieve.mockResolvedValueOnce(cs({ status: "complete", ...over }))
    const run = new TestProvider(fake).deletePayment({
      data: storedData(),
    } as never)
    if (refuses) {
      await expect(run).rejects.toThrow(PAYMENT_PENDING_MESSAGE)
    } else {
      await expect(run).resolves.toBeDefined()
    }
  })

  it("Stripe unreachable: delete fails closed (nobody can prove it unpaid)", async () => {
    const fake = fakeStripe()
    fake.retrieve.mockRejectedValueOnce(unreachable())
    await expect(
      new TestProvider(fake).deletePayment({ data: storedData() } as never)
    ).rejects.toThrow(/ECONNREFUSED/)
    expect(fake.expire).not.toHaveBeenCalled()
  })

  it.each([
    [
      "paid",
      async (f: Fake) =>
        f.retrieve.mockResolvedValueOnce(
          cs({ status: "complete", payment_status: "paid" })
        ),
    ],
    [
      "Stripe unreachable",
      async (f: Fake) => f.retrieve.mockRejectedValueOnce(unreachable()),
    ],
  ])(
    "cancel never throws: %s logs payment.refund_required",
    async (_n, arrange) => {
      const fake = fakeStripe()
      await arrange(fake)
      const p = new TestProvider(fake)
      await expect(
        p.cancelPayment({ data: storedData() } as never)
      ).resolves.toEqual({ data: storedData() })
      expect(logged(p.log)).toContain("payment.refund_required")
      expect(logged(p.log)).toContain("reason=cancel_after_payment")
    }
  )

  it("cancel of an open session expires it; no data gives {}", async () => {
    const fake = fakeStripe()
    const p = new TestProvider(fake)
    await p.cancelPayment({ data: storedData() } as never)
    expect(fake.expire).toHaveBeenCalledTimes(1)
    expect(await p.cancelPayment({} as never)).toEqual({ data: {} })
  })

  it("refundPayment never refunds, also without data", async () => {
    const p = new TestProvider(fakeStripe())
    await expect(p.refundPayment({} as never)).rejects.toThrow(/not automated/)
  })
})

describe("updatePayment", () => {
  it("amount changed after payment: refuses, creates nothing", async () => {
    const fake = fakeStripe()
    fake.retrieve.mockResolvedValueOnce(
      cs({ status: "complete", payment_status: "paid" })
    )
    await expect(
      new TestProvider(fake).updatePayment({
        amount: 20,
        data: storedData(),
      } as never)
    ).rejects.toThrow(PAYMENT_PENDING_MESSAGE)
    expect(fake.create).not.toHaveBeenCalled()
  })

  it.each([
    ["an unsupported locale", { locale: "en" }],
    ["a malformed order_ref", { order_ref: "x" }],
  ])("refuses stored data with %s", async (_n, over) => {
    const fake = fakeStripe()
    await expect(
      new TestProvider(fake).updatePayment({
        amount: 20,
        data: storedData(over),
      } as never)
    ).rejects.toThrow(/Invalid session data/)
    expect(fake.create).not.toHaveBeenCalled()
  })

  it("same amount but no Checkout Session yet: creates one", async () => {
    const fake = fakeStripe()
    const out = await new TestProvider(fake).updatePayment({
      amount: 12.95,
      data: storedData({ checkout_session_id: undefined }),
    } as never)
    expect(fake.retrieve).not.toHaveBeenCalled()
    expect(fake.create).toHaveBeenCalledTimes(1)
    expect(out.data).toMatchObject({ checkout_session_id: CS_ID, revision: 1 })
  })

  it("refuses no data", async () => {
    await expect(
      new TestProvider(fakeStripe()).updatePayment({ amount: 1 } as never)
    ).rejects.toThrow(/Invalid session data/)
  })
})

describe("getWebhookActionAndData", () => {
  const secret = "whsec_unit_provider"
  const event = (
    type: string,
    session: Record<string, unknown>,
    livemode = false
  ) =>
    JSON.stringify({
      id: "evt_unit_p",
      object: "event",
      type,
      livemode,
      data: { object: session },
    })
  const call = (p: TestProvider, rawData: string, s = secret) =>
    p.getWebhookActionAndData({
      rawData,
      headers: {
        "stripe-signature": Stripe.webhooks.generateTestHeaderString({
          payload: rawData,
          secret: s,
        }),
      },
      data: {},
    } as never)

  const paid = cs({ status: "complete", payment_status: "paid" })

  it("captured: amount from Stripe in major units", async () => {
    const p = new TestProvider(fakeStripe())
    expect(await call(p, event("checkout.session.completed", paid))).toEqual({
      action: PaymentActions.SUCCESSFUL,
      data: { session_id: SESSION_ID, amount: "12.95" },
    })
  })

  it.each([
    ["checkout.session.async_payment_failed", PaymentActions.FAILED],
    ["checkout.session.expired", PaymentActions.CANCELED],
  ])("%s -> %s with amount 0", async (type, action) => {
    const p = new TestProvider(fakeStripe())
    expect(await call(p, event(type, cs()))).toEqual({
      action,
      data: { session_id: SESSION_ID, amount: 0 },
    })
  })

  it("amount mismatch: not supported and warned", async () => {
    const p = new TestProvider(fakeStripe())
    const res = await call(
      p,
      event("checkout.session.completed", { ...paid, amount_total: 1 })
    )
    expect(res.action).toBe(PaymentActions.NOT_SUPPORTED)
    expect(p.log.warn.mock.calls.flat().join("\n")).toContain(
      "payment.amount_mismatch"
    )
  })

  it.each([
    ["a livemode event", event("checkout.session.completed", paid, true)],
    ["an unhandled type", event("charge.refunded", paid)],
    ["a wrong secret", event("checkout.session.completed", paid)],
  ])("%s is not supported", async (n, raw) => {
    const p = new TestProvider(fakeStripe())
    const res = await call(
      p,
      raw,
      n === "a wrong secret" ? "whsec_other" : secret
    )
    expect(res).toEqual({ action: PaymentActions.NOT_SUPPORTED })
  })

  it("no webhook secret configured or no signature header: not supported", async () => {
    const raw = event("checkout.session.completed", paid)
    const noSecret = new TestProvider(fakeStripe(), logger(), {
      storefrontUrl: "https://shop.example",
    })
    expect((await call(noSecret, raw)).action).toBe(
      PaymentActions.NOT_SUPPORTED
    )
    expect(logged(noSecret.log)).toContain("webhook.signature_invalid")
    const p = new TestProvider(fakeStripe())
    expect(
      (await p.getWebhookActionAndData({ rawData: raw, data: {} } as never))
        .action
    ).toBe(PaymentActions.NOT_SUPPORTED)
  })
})

describe("payment pending helpers", () => {
  it("matches by code, or by exact message after a workflow rethrow", () => {
    expect(isPaymentPendingError(paymentPendingError())).toBe(true)
    expect(isPaymentPendingError(new Error(PAYMENT_PENDING_MESSAGE))).toBe(true)
    expect(isPaymentPendingError({ code: PAYMENT_PENDING_CODE })).toBe(true)
    expect(isPaymentPendingError(new Error("other"))).toBe(false)
    expect(isPaymentPendingError(null)).toBe(false)
    expect(isPaymentPendingError(undefined)).toBe(false)
  })

  it("paymentInFlight only for complete sessions not failed asynchronously", () => {
    expect(paymentInFlight({ status: "open" })).toBe(false)
    expect(paymentInFlight({ status: "expired" })).toBe(false)
    expect(
      paymentInFlight({ status: "complete", payment_status: "paid" })
    ).toBe(true)
    expect(
      paymentInFlight({
        status: "complete",
        payment_status: "unpaid",
        payment_intent: null,
      })
    ).toBe(true)
    expect(
      paymentInFlight({
        status: "complete",
        payment_status: "unpaid",
        payment_intent: { status: "canceled" },
      })
    ).toBe(false)
  })
})

describe("read-only surface (public.ts)", () => {
  it("no lookup without a key", () => {
    expect(createCheckoutSessionLookup({})).toBeNull()
  })

  it("Stripe unreachable: the lookup rejects with a connection error", async () => {
    // A localhost port nothing listens on, through the test-only fixture hook.
    const lookup = createCheckoutSessionLookup({
      NODE_ENV: "test",
      STRIPE_TEST_SECRET_KEY: "sk_test_unit",
      STRIPE_FIXTURE_API_URL: "http://127.0.0.1:1",
    })
    expect(lookup).not.toBeNull()
    await expect(lookup!("cs_test_1")).rejects.toMatchObject({
      type: "StripeConnectionError",
    })
  }, 15_000)

  it("paid time: PaymentIntent first, then the session, else null", () => {
    expect(
      checkoutPaidAtMs({ created: 5, payment_intent: { created: 7 } })
    ).toBe(7000)
    expect(checkoutPaidAtMs({ created: 5, payment_intent: "pi_1" })).toBe(5000)
    expect(checkoutPaidAtMs({ payment_intent: {} })).toBeNull()
    expect(checkoutPaidAtMs(null)).toBeNull()
  })
})

describe("stripeOptionsFromEnv default environment (B121-06)", () => {
  it("reads process.env when no env is passed", () => {
    const { stripeOptionsFromEnv } = jest.requireActual("../client")
    expect(() => stripeOptionsFromEnv()).not.toThrow()
  })
})
