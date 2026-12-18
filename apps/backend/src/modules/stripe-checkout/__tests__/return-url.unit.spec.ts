import StripeCheckoutProviderService from "../service"
import {
  normalizeReturnBase,
  ReturnSecretConfigError,
  returnSigningKeys,
  signReturnBase,
  verifyReturnBase,
} from "../return-url"
import { stripeOptionsFromEnv } from "../client"

/**
 * AG-007-05: the store return URL. The provider uses a passed URL only with
 * the start route's HMAC for that cart; without one it keeps STOREFRONT_URL.
 */

const KEY = "sk_test_unit_return_url"
const SESSION_ID = "payses_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const CART_ID = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const OTHER_CART = "cart_01BRZ3NDEKTSV4RRFFQ69G5FAV"
const ORDER_REF = "AbCdEfGhIjKlMnOpQrStUv"
const STORE = "https://store-b.example.test"

function cs(over: Record<string, unknown> = {}) {
  return {
    id: "cs_test_ret1",
    status: "open",
    livemode: false,
    url: "https://checkout.example/1",
    expires_at: 2_000_000_000,
    ...over,
  }
}

function setup(options: Record<string, string | undefined> = {}) {
  const create = jest.fn(async () => cs())
  const retrieve = jest.fn(async () => cs())
  const expire = jest.fn(async () => cs({ status: "expired" }))
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  class P extends StripeCheckoutProviderService {
    protected client() {
      return { checkout: { sessions: { create, retrieve, expire } } } as never
    }
  }
  const provider = new P({ logger: log } as never, {
    apiKey: KEY,
    storefrontUrl: "http://localhost:8000/",
    ...options,
  })
  return { provider, create, retrieve, expire, log }
}

const start = (data: Record<string, unknown>) => ({
  amount: "12.95",
  currency_code: "eur",
  data: {
    session_id: SESSION_ID,
    cart_id: CART_ID,
    order_ref: ORDER_REF,
    locale: "nl",
    ...data,
  },
})

const urls = (create: jest.Mock) => {
  const params = create.mock.calls[0][0]
  return [params.success_url, params.cancel_url]
}

describe("normalizeReturnBase", () => {
  it.each([
    ["https://store.example", "https://store.example"],
    ["https://store.example/", "https://store.example"],
    ["https://store.example/shop//", "https://store.example/shop"],
    ["http://localhost:8001", "http://localhost:8001"],
    ["http://127.0.0.1:8001/", "http://127.0.0.1:8001"],
    ["https://Store.Example/Shop", "https://store.example/Shop"],
  ])("accepts %s", (input, out) => {
    expect(normalizeReturnBase(input)).toBe(out)
  })

  it.each([
    "javascript:alert(1)",
    "ftp://store.example",
    "http://store.example",
    "https://evil.example\\@store.example",
    "https://store.example\t/a",
    "https://store.example/a b",
    "https://store.example/\u0000",
    "https://user:pw@store.example",
    "https://store.example/?next=evil",
    "https://store.example/#x",
    "https://store.example?",
    "https://store.example:99999",
    "not a url",
    "",
    `https://store.example/${"a".repeat(2048)}`,
    42,
    null,
  ])("refuses %p", (input) => {
    expect(normalizeReturnBase(input)).toBeNull()
  })
})

describe("signReturnBase / verifyReturnBase", () => {
  const signed = signReturnBase(KEY, CART_ID, STORE)

  it("verifies only the same key, cart and URL", () => {
    expect(
      verifyReturnBase(KEY, CART_ID, signed.return_base, signed.return_sig)
    ).toBe(true)
    for (const [key, cart, base, sig] of [
      ["sk_test_other", CART_ID, STORE, signed.return_sig],
      [KEY, OTHER_CART, STORE, signed.return_sig],
      [KEY, CART_ID, "https://evil.example", signed.return_sig],
      [KEY, CART_ID, `${STORE}/`, signed.return_sig],
      [KEY, CART_ID, STORE, `${signed.return_sig}00`],
      [KEY, CART_ID, STORE, signed.return_sig.toUpperCase()],
      [KEY, CART_ID, STORE, "0".repeat(64)],
      [undefined, CART_ID, STORE, signed.return_sig],
      [KEY, undefined, STORE, signed.return_sig],
      [KEY, CART_ID, STORE, undefined],
    ]) {
      expect(verifyReturnBase(key, cart, base, sig)).toBe(false)
    }
  })

  it("never verifies an invalid URL, even when signed", () => {
    const bad = signReturnBase(KEY, CART_ID, "javascript:alert(1)")
    expect(
      verifyReturnBase(KEY, CART_ID, bad.return_base, bad.return_sig)
    ).toBe(false)
  })
})

describe("provider return URL", () => {
  it("without return fields: STOREFRONT_URL (demo store)", async () => {
    const { provider, create } = setup()
    const out = await provider.initiatePayment(start({}) as never)
    expect(urls(create)).toEqual([
      `http://localhost:8000/nl/checkout/return?ref=${ORDER_REF}`,
      `http://localhost:8000/nl/checkout/cancelled?ref=${ORDER_REF}`,
    ])
    expect(out.data).not.toHaveProperty("return_base")
  })

  it("with the start route's signature: the store URL, kept in the data", async () => {
    const { provider, create } = setup()
    const signed = signReturnBase(KEY, CART_ID, STORE)
    const out = await provider.initiatePayment(start(signed) as never)
    expect(urls(create)).toEqual([
      `${STORE}/nl/checkout/return?ref=${ORDER_REF}`,
      `${STORE}/nl/checkout/cancelled?ref=${ORDER_REF}`,
    ])
    expect(out.data).toMatchObject(signed)
  })

  it.each([
    ["no signature", { return_base: "https://evil.example" }],
    ["signature only", { return_sig: "0".repeat(64) }],
    [
      "URL swapped",
      {
        ...signReturnBase(KEY, CART_ID, STORE),
        return_base: "https://evil.example",
      },
    ],
    ["another cart's signature", signReturnBase(KEY, OTHER_CART, STORE)],
    [
      "signed with another key",
      signReturnBase("sk_test_attacker", CART_ID, "https://evil.example"),
    ],
    ["empty strings", { return_base: "", return_sig: "" }],
  ])("refuses %s and creates no session", async (_name, data) => {
    const { provider, create, log } = setup()
    await expect(
      provider.initiatePayment(start(data) as never)
    ).rejects.toThrow(/checkout start route/)
    expect(create).not.toHaveBeenCalled()
    const warned = log.warn.mock.calls.flat().join("\n")
    expect(warned).toContain("return_url_refused")
    expect(warned).not.toContain("evil")
  })

  it("updatePayment keeps the signed store URL", async () => {
    const { provider, create } = setup()
    const signed = signReturnBase(KEY, CART_ID, STORE)
    const out = await provider.updatePayment({
      amount: 20,
      data: {
        session_id: SESSION_ID,
        cart_id: CART_ID,
        order_ref: ORDER_REF,
        locale: "de",
        checkout_session_id: "cs_test_ret0",
        amount_cents: 1295,
        ...signed,
      },
    } as never)
    expect(urls(create)[0]).toBe(`${STORE}/de/checkout/return?ref=${ORDER_REF}`)
    expect(out.data).toMatchObject(signed)
  })

  it("updatePayment refuses a forged URL before expiring anything", async () => {
    const { provider, create, retrieve, expire } = setup()
    await expect(
      provider.updatePayment({
        amount: 20,
        data: {
          session_id: SESSION_ID,
          cart_id: CART_ID,
          order_ref: ORDER_REF,
          locale: "nl",
          checkout_session_id: "cs_test_ret0",
          amount_cents: 1295,
          return_base: "https://evil.example",
          return_sig: signReturnBase(KEY, CART_ID, STORE).return_sig,
        },
      } as never)
    ).rejects.toThrow(/checkout start route/)
    expect(retrieve).not.toHaveBeenCalled()
    expect(expire).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })
})

/**
 * AG-007-17: a dedicated signing secret with a previous-key grace window, so
 * rotating the Stripe key (or the signing secret) does not break open store
 * sessions.
 */
describe("return URL key rotation", () => {
  const SECRET = "r".repeat(32)
  const OLD_SECRET = "o".repeat(32)
  const update = (signed: Record<string, string>) => ({
    amount: 20,
    data: {
      session_id: SESSION_ID,
      cart_id: CART_ID,
      order_ref: ORDER_REF,
      locale: "nl",
      checkout_session_id: "cs_test_ret0",
      amount_cents: 1295,
      ...signed,
    },
  })

  it("returnSigningKeys: dedicated secret first, Stripe key only as fallback", () => {
    expect(returnSigningKeys({ apiKey: KEY })).toEqual({
      sign: KEY,
      verify: [KEY],
    })
    expect(
      returnSigningKeys({
        apiKey: KEY,
        returnSecret: SECRET,
        returnSecretPrevious: OLD_SECRET,
      })
    ).toEqual({ sign: SECRET, verify: [SECRET, OLD_SECRET] })
    expect(
      returnSigningKeys({ returnSecret: SECRET, returnSecretPrevious: SECRET })
    ).toEqual({ sign: SECRET, verify: [SECRET] })
    // A previous key alone verifies nothing: there is no key to re-sign with.
    expect(returnSigningKeys({ returnSecretPrevious: OLD_SECRET })).toEqual({
      sign: undefined,
      verify: [],
    })
  })

  it("verifyReturnBase accepts any listed key and nothing else", () => {
    const old = signReturnBase(OLD_SECRET, CART_ID, STORE)
    expect(
      verifyReturnBase([SECRET, OLD_SECRET], CART_ID, STORE, old.return_sig)
    ).toBe(true)
    expect(verifyReturnBase([SECRET], CART_ID, STORE, old.return_sig)).toBe(
      false
    )
    expect(verifyReturnBase([], CART_ID, STORE, old.return_sig)).toBe(false)
    expect(verifyReturnBase([""], CART_ID, STORE, old.return_sig)).toBe(false)
  })

  it("a Stripe key rotation no longer breaks a session signed with the dedicated secret", async () => {
    const signed = signReturnBase(SECRET, CART_ID, STORE)
    const { provider, create } = setup({
      apiKey: "sk_test_rotated_key",
      returnSecret: SECRET,
    })
    const out = await provider.updatePayment(update(signed) as never)
    expect(urls(create)[0]).toBe(`${STORE}/nl/checkout/return?ref=${ORDER_REF}`)
    expect(out.data).toMatchObject(signed)
  })

  it("migration: a session signed with the old Stripe key passes in the grace window and is re-signed", async () => {
    const legacy = signReturnBase(KEY, CART_ID, STORE)
    const { provider, create } = setup({
      apiKey: "sk_test_rotated_key",
      returnSecret: SECRET,
      returnSecretPrevious: KEY,
    })
    const out = await provider.updatePayment(update(legacy) as never)
    expect(urls(create)[0]).toBe(`${STORE}/nl/checkout/return?ref=${ORDER_REF}`)
    expect(out.data).toMatchObject(signReturnBase(SECRET, CART_ID, STORE))
    expect(out.data?.return_sig).not.toBe(legacy.return_sig)
  })

  it("secret rotation: previous secret accepted, then refused once removed", async () => {
    const old = signReturnBase(OLD_SECRET, CART_ID, STORE)
    const grace = setup({
      returnSecret: SECRET,
      returnSecretPrevious: OLD_SECRET,
    })
    await expect(
      grace.provider.updatePayment(update(old) as never)
    ).resolves.toBeDefined()

    const after = setup({ returnSecret: SECRET })
    await expect(
      after.provider.updatePayment(update(old) as never)
    ).rejects.toThrow(/checkout start route/)
    expect(after.expire).not.toHaveBeenCalled()
    expect(after.create).not.toHaveBeenCalled()
  })

  it("with a dedicated secret, a signature made with the Stripe key is refused", async () => {
    const { provider, create } = setup({ returnSecret: SECRET })
    await expect(
      provider.initiatePayment(
        start(signReturnBase(KEY, CART_ID, STORE)) as never
      )
    ).rejects.toThrow(/checkout start route/)
    expect(create).not.toHaveBeenCalled()
  })

  it("the grace key never helps a forged URL", async () => {
    const { provider, create } = setup({
      returnSecret: SECRET,
      returnSecretPrevious: OLD_SECRET,
    })
    await expect(
      provider.initiatePayment(
        start({
          return_base: "https://evil.example",
          return_sig: signReturnBase(OLD_SECRET, CART_ID, STORE).return_sig,
        }) as never
      )
    ).rejects.toThrow(/checkout start route/)
    expect(create).not.toHaveBeenCalled()
  })

  it("stripeOptionsFromEnv reads both secrets and refuses a short one by name only", () => {
    expect(
      stripeOptionsFromEnv({
        CHECKOUT_RETURN_SECRET: SECRET,
        CHECKOUT_RETURN_SECRET_PREVIOUS: OLD_SECRET,
      })
    ).toMatchObject({ returnSecret: SECRET, returnSecretPrevious: OLD_SECRET })
    expect(stripeOptionsFromEnv({})).toMatchObject({
      returnSecret: undefined,
      returnSecretPrevious: undefined,
    })
    let message = ""
    try {
      stripeOptionsFromEnv({ CHECKOUT_RETURN_SECRET: "short-secret-value" })
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).toContain("CHECKOUT_RETURN_SECRET")
    expect(message).not.toContain("short-secret-value")
  })

  it("refuses a short CHECKOUT_RETURN_SECRET_PREVIOUS by name only", () => {
    let message = ""
    try {
      stripeOptionsFromEnv({
        CHECKOUT_RETURN_SECRET: SECRET,
        CHECKOUT_RETURN_SECRET_PREVIOUS: "short-previous-value",
      })
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).toContain("CHECKOUT_RETURN_SECRET_PREVIOUS")
    expect(message).not.toContain("short-previous-value")
  })

  it("rejects a short dedicated secret with a configuration error", () => {
    expect(() =>
      stripeOptionsFromEnv({ CHECKOUT_RETURN_SECRET: "short" })
    ).toThrow(ReturnSecretConfigError)
  })

  it("requires CHECKOUT_RETURN_SECRET in production when a Stripe key is set", () => {
    const env = {
      NODE_ENV: "production",
      STRIPE_TEST_SECRET_KEY: "sk_test_" + "a".repeat(24),
    }
    expect(() => stripeOptionsFromEnv(env)).toThrow(/CHECKOUT_RETURN_SECRET/)
    expect(() =>
      stripeOptionsFromEnv({ ...env, CHECKOUT_RETURN_SECRET: SECRET })
    ).not.toThrow()
    expect(() => stripeOptionsFromEnv({ NODE_ENV: "production" })).not.toThrow()
  })
})
