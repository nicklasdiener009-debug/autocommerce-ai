import { isStripeWebhookUrl } from "../stripe-webhook"

/** B123-05: every URL Medusa resolves to our Stripe provider runs the guard. */
describe("isStripeWebhookUrl", () => {
  it.each([
    "/hooks/payment/stripe-checkout_stripe-checkout",
    "/hooks/payment/stripe-checkout_stripe-checkout/",
    "/hooks/payment/stripe-checkout_stripe-checkout?x=1",
    "/hooks/payment/pp_stripe-checkout_stripe-checkout",
    "/hooks/payment/stripe-checkout%5Fstripe-checkout",
    "/hooks/payment/%70p_stripe-checkout_stripe-checkout",
    "/hooks/payment/pp%5Fstripe-checkout%5fstripe-checkout",
  ])("matches %s", (url) => expect(isStripeWebhookUrl(url)).toBe(true))

  it.each([
    undefined,
    "",
    "/hooks/payment/pp_system_default",
    "/hooks/payment/stripe-checkout_stripe-checkoutx",
    "/hooks/payment/Stripe-checkout_stripe-checkout",
    "/hooks/payment/pp_pp_stripe-checkout_stripe-checkout",
    "/hooks/payment/%E0%A4%A",
    "/hooks/payment/stripe-checkout_stripe-checkout/extra",
    "/store/carts",
  ])("does not match %s", (url) => expect(isStripeWebhookUrl(url)).toBe(false))
})
