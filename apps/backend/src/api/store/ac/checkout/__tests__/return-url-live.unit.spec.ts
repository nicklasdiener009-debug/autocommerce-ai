import { resolveReturnBase, StoreReturnUrlError } from "../return-url"
import { recordProviderStripeKey } from "../../../../../modules/stripe-checkout/guard"
import { STORE_LAUNCH_MODULE } from "../../../../../modules/store-launch/setup"

/**
 * B132-08 (IR-W2-101 L1, A3): the live-payments refusal with the REAL
 * stripeOptionsFromEnv (return-url.unit.spec.ts mocks it). Every live case
 * must answer the 409 StoreReturnUrlError with the refusal log line, never a
 * 500, and the provider's boot-time key is checked as well as the env key.
 */

const L = "_" + "live_"
const SK_LIVE = "sk" + L + "unit_FAKE_VALUE"
const POLICY = {
  AC_ALLOW_LIVE_PAYMENTS: "true",
  AC_LIVE_PAYMENT_STORES: "acstore_01ABC",
  NODE_ENV: "production",
  AC_ENVIRONMENT: "production",
  CHECKOUT_RETURN_SECRET: "r".repeat(40),
}
const KEYS = [
  ...Object.keys(POLICY),
  "STRIPE_TEST_SECRET_KEY",
  "STRIPE_LIVE_SECRET_KEY",
]

function scope(profile: { id: string; storefront_url: string } | null) {
  return {
    resolve: (k: string) =>
      k === STORE_LAUNCH_MODULE
        ? { findStoreByChannel: async () => profile }
        : undefined,
  } as never
}

const cart = { id: "cart_1", sales_channel_id: "sc_1" }
const LISTED = { id: "acstore_01ABC", storefront_url: "https://a.example" }

describe("resolveReturnBase with the real Stripe options (B132-08)", () => {
  let saved: Record<string, string | undefined>
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  })
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    recordProviderStripeKey(undefined)
  })

  const refused = async (profile: typeof LISTED | null) => {
    const logger = { warn: jest.fn() }
    await expect(
      resolveReturnBase(scope(profile), cart, logger)
    ).rejects.toBeInstanceOf(StoreReturnUrlError)
    const line = logger.warn.mock.calls.flat().join("\n")
    expect(line).toContain("start.live_payments_refused")
    expect(line).not.toContain("FAKE_VALUE")
  }

  it.each([
    ["full policy, listed store (code gate closed)", POLICY, LISTED],
    ["flag missing", { ...POLICY, AC_ALLOW_LIVE_PAYMENTS: "" }, LISTED],
    ["staging", { ...POLICY, AC_ENVIRONMENT: "staging" }, LISTED],
    ["demo store", POLICY, null],
  ])("L1: live key, %s: 409 + refusal log, never 500", async (_n, env, p) => {
    Object.assign(process.env, env, { STRIPE_LIVE_SECRET_KEY: SK_LIVE })
    delete process.env.STRIPE_TEST_SECRET_KEY
    await refused(p)
  })

  it("L1/L8: a live key under STRIPE_TEST_SECRET_KEY answers 409", async () => {
    Object.assign(process.env, POLICY, { STRIPE_TEST_SECRET_KEY: SK_LIVE })
    delete process.env.STRIPE_LIVE_SECRET_KEY
    await refused(LISTED)
  })

  it("L8: a test key under STRIPE_LIVE_SECRET_KEY answers 409", async () => {
    Object.assign(process.env, POLICY, {
      STRIPE_LIVE_SECRET_KEY: "sk_test_unit",
    })
    await refused(LISTED)
  })

  it("A3: env has a test key but the provider was built with a live key: 409", async () => {
    Object.assign(process.env, POLICY, {
      STRIPE_TEST_SECRET_KEY: "sk_test_unit",
    })
    delete process.env.STRIPE_LIVE_SECRET_KEY
    recordProviderStripeKey(SK_LIVE)
    await refused(LISTED)
  })

  it("test keys everywhere: a listed store gets a signed return base", async () => {
    Object.assign(process.env, POLICY, {
      STRIPE_TEST_SECRET_KEY: "sk_test_unit",
    })
    delete process.env.STRIPE_LIVE_SECRET_KEY
    recordProviderStripeKey("sk_test_unit")
    const logger = { warn: jest.fn() }
    const out = await resolveReturnBase(scope(LISTED), cart, logger)
    expect(out).toMatchObject({ return_base: "https://a.example" })
    expect(logger.warn).not.toHaveBeenCalled()
  })
})
