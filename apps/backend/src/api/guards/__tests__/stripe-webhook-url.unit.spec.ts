import {
  STRIPE_WEBHOOK_PATH,
  isStripeProviderId,
  isStripeWebhookRequest,
  isStripeWebhookUrl,
  stripeWebhookRouteGuard,
} from "../stripe-webhook"

/** B123-05 / IR-W2-113 M1: every URL Express routes to our provider is ours. */
describe("isStripeWebhookUrl", () => {
  it.each([
    "/hooks/payment/stripe-checkout_stripe-checkout",
    "/hooks/payment/stripe-checkout_stripe-checkout/",
    "/hooks/payment/stripe-checkout_stripe-checkout?x=1",
    "/hooks/payment/pp_stripe-checkout_stripe-checkout",
    "/hooks/payment/stripe-checkout%5Fstripe-checkout",
    "/hooks/payment/%70p_stripe-checkout_stripe-checkout",
    "/hooks/payment/pp%5Fstripe-checkout%5fstripe-checkout",
    // IR-W2-113 M1: Express matches the route prefix without case.
    "/HOOKS/PAYMENT/stripe-checkout_stripe-checkout",
    "/hooks/Payment/pp_stripe-checkout_stripe-checkout",
    "/Hooks/payment/STRIPE-CHECKOUT_STRIPE-CHECKOUT",
    "/hooks/payment/PP_stripe-checkout_stripe-checkout",
  ])("matches %s", (url) => expect(isStripeWebhookUrl(url)).toBe(true))

  it.each([
    undefined,
    "",
    "/hooks/payment/pp_system_default",
    "/hooks/payment/stripe-checkout_stripe-checkoutx",
    "/hooks/payment/pp_pp_stripe-checkout_stripe-checkout",
    "/hooks/payment/%E0%A4%A",
    "/hooks/payment/stripe-checkout_stripe-checkout/extra",
    "/store/carts",
  ])("does not match %s", (url) => expect(isStripeWebhookUrl(url)).toBe(false))
})

describe("isStripeWebhookRequest (Express's decoded :provider first)", () => {
  it.each([
    "stripe-checkout_stripe-checkout",
    "pp_stripe-checkout_stripe-checkout",
    "Stripe-Checkout_stripe-checkout",
    "PP_STRIPE-CHECKOUT_STRIPE-CHECKOUT",
  ])("param %s is ours whatever the URL says", (provider) =>
    expect(
      isStripeWebhookRequest({ params: { provider }, originalUrl: "/x" })
    ).toBe(true)
  )

  it("other providers and non-strings are not ours", () => {
    expect(isStripeProviderId("pp_system_default")).toBe(false)
    expect(isStripeProviderId(undefined)).toBe(false)
    expect(isStripeProviderId(["stripe-checkout_stripe-checkout"])).toBe(false)
    expect(
      isStripeWebhookRequest({
        params: { provider: "pp_system_default" },
        originalUrl: "/hooks/payment/pp_system_default",
      })
    ).toBe(false)
  })

  it("falls back to a case-insensitive URL parse without params", () => {
    expect(
      isStripeWebhookRequest({
        originalUrl: "/HOOKS/PAYMENT/stripe-checkout_stripe-checkout",
      })
    ).toBe(true)
    expect(
      isStripeWebhookRequest({ url: "/hooks/payment/pp_system_default" })
    ).toBe(false)
  })
})

describe("stripeWebhookRouteGuard", () => {
  const run = async (originalUrl: string, provider?: string) => {
    const warn = jest.fn()
    const logger = { info: jest.fn(), warn, error: jest.fn() }
    const res: any = {
      statusCode: 0,
      body: undefined,
      status(c: number) {
        this.statusCode = c
        return this
      },
      json(b: unknown) {
        this.body = b
        return this
      },
    }
    const req: any = {
      originalUrl,
      url: originalUrl,
      params: provider ? { provider } : {},
      headers: {},
      scope: { resolve: () => logger },
    }
    const next = jest.fn()
    await stripeWebhookRouteGuard(req, res, next)
    return { res, next, warn }
  }

  it.each([
    [
      "/HOOKS/PAYMENT/stripe-checkout_stripe-checkout",
      "stripe-checkout_stripe-checkout",
    ],
    [
      "/hooks/Payment/pp_stripe-checkout_stripe-checkout",
      "pp_stripe-checkout_stripe-checkout",
    ],
    [
      "/hooks/payment/pp_stripe-checkout_stripe-checkout",
      "pp_stripe-checkout_stripe-checkout",
    ],
    [
      "/hooks/payment/stripe-checkout%5Fstripe-checkout",
      "stripe-checkout_stripe-checkout",
    ],
    [`${STRIPE_WEBHOOK_PATH}/`, "stripe-checkout_stripe-checkout"],
    [
      "/hooks/payment/Stripe-checkout_stripe-checkout",
      "Stripe-checkout_stripe-checkout",
    ],
  ])(
    "%s: 404 non_canonical_webhook_url, never reaches the route",
    async (url, p) => {
      const { res, next, warn } = await run(url, p)
      expect(res.statusCode).toBe(404)
      expect(res.body).toEqual({
        code: "non_canonical_webhook_url",
        message: "Not found",
      })
      expect(next).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0][0]).toContain("non_canonical_webhook_url")
    }
  )

  it("the canonical path runs the full guard (unsigned: 400 invalid_signature)", async () => {
    const { res, next } = await run(
      `${STRIPE_WEBHOOK_PATH}?x=1`,
      "stripe-checkout_stripe-checkout"
    )
    expect(res.statusCode).toBe(400)
    expect(res.body.code).toBe("invalid_signature")
    expect(next).not.toHaveBeenCalled()
  })

  it("other providers pass through untouched", async () => {
    const { res, next } = await run(
      "/hooks/payment/pp_system_default",
      "pp_system_default"
    )
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(0)
  })
})
