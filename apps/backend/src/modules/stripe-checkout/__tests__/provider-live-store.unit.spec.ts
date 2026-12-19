import StripeCheckoutProviderService from "../service"
import { signReturnBase } from "../return-url"
import { providerStripeKey, recordProviderStripeKey } from "../guard"

/**
 * B132-08 (IR-W2-101 L2): provider-side store check. The key check is
 * replaced by a no-op here to simulate an OPEN code gate (the real gate is
 * closed in this build, see guard.unit.spec.ts), so this spec reaches the
 * check behind it: a live session needs a return base signed by the checkout
 * start route; the STOREFRONT_URL fallback never pays live.
 */
jest.mock("../guard", () => ({
  ...jest.requireActual("../guard"),
  assertStripeKeyAllowed: jest.fn(),
}))

const LIVE = "sk_" + "live_" + "unit_FAKE_VALUE"
const SESSION_ID = "payses_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const CART_ID = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const ORDER_REF = "AbCdEfGhIjKlMnOpQrStUv"
const RETURN_SECRET = "r".repeat(40)

function logger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
}

class TestProvider extends StripeCheckoutProviderService {
  readonly create = jest.fn(async () => {
    throw new Error("stop after create")
  })
  constructor(
    readonly log = logger(),
    apiKey = LIVE
  ) {
    super(
      { logger: log } as never,
      {
        apiKey,
        returnSecret: RETURN_SECRET,
        storefrontUrl: "https://shop.example/",
        webhookSecret: "whsec_unit_provider",
      } as never
    )
  }
  protected client() {
    return { checkout: { sessions: { create: this.create } } } as never
  }
}

const startData = (over: Record<string, unknown> = {}) => ({
  session_id: SESSION_ID,
  cart_id: CART_ID,
  order_ref: ORDER_REF,
  locale: "nl",
  email: "buyer@example.com",
  ...over,
})

const initiate = (p: TestProvider, data: Record<string, unknown>) =>
  p.initiatePayment({
    amount: "12.95",
    currency_code: "EUR",
    data,
  } as never)

describe("B132-08: provider-side live store check (L2) and key record (A3)", () => {
  afterEach(() => recordProviderStripeKey(undefined))

  it("refuses a live session without a store return base, before any Stripe call", async () => {
    const p = new TestProvider()
    await expect(initiate(p, startData())).rejects.toThrow(
      /cannot take payments/
    )
    expect(p.create).not.toHaveBeenCalled()
    const warned = p.log.warn.mock.calls.flat().join("\n")
    expect(warned).toContain("checkout_session.live_without_store")
    expect(warned).not.toContain("FAKE_VALUE")
  })

  it("lets a live session with a signed store return base reach Stripe", async () => {
    const p = new TestProvider()
    const signed = signReturnBase(
      RETURN_SECRET,
      CART_ID,
      "https://store-a.example"
    )
    await expect(initiate(p, startData(signed))).rejects.toThrow(
      /stop after create/
    )
    expect(p.create).toHaveBeenCalledTimes(1)
  })

  it("a test key keeps the STOREFRONT_URL fallback", async () => {
    const p = new TestProvider(logger(), "sk_test_unit")
    await expect(initiate(p, startData())).rejects.toThrow(/stop after create/)
    expect(p.create).toHaveBeenCalledTimes(1)
  })

  it("A3: the provider records the key it was built with", () => {
    new TestProvider(logger(), "sk_test_recorded")
    expect(providerStripeKey()).toBe("sk_test_recorded")
  })
})
