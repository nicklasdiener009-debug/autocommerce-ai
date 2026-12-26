import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { POST } from "../[cart_id]/start/route"
import { resolveReturnBase, StoreReturnUrlError } from "../return-url"
import { bindingHash } from "../../../../../lib/checkout/cart-binding"
import { ORDER_ACCESS_MODULE } from "../../../../../modules/order-access"
import { STORE_LAUNCH_MODULE } from "../../../../../modules/store-launch/setup"
import { PRICING_MODULE } from "../../../../../modules/pricing"
import { verifyReturnBase } from "../../../../../modules/stripe-checkout/return-url"
import { closeRateLimitRedis } from "../../../../../lib/rate-limit/redis"

/**
 * AG-007-05: the start route picks the Stripe return URL from the cart's store
 * profile. Workflows, Query and Stripe are fakes; the HTTP suite
 * (checkout-store-return.spec.ts) runs the same path against Medusa.
 */

const KEY = "sk_test_unit_start_return"
const mockEnv = {
  apiKey: KEY as string | undefined,
  returnSecret: undefined as string | undefined,
  /** Real stripeOptionsFromEnv throws LiveStripeKeyError for a refused key. */
  throwLive: false,
  /** Any other failure while reading the Stripe options. */
  throwOther: false,
}
// The paused/archived store check (AG-014-02) has its own unit test
// (lib/checkout/__tests__/store-active.unit.spec.ts); here every store is open.
jest.mock("../../../../../lib/checkout/store-active", () => ({
  assertStoreActive: jest.fn(async () => undefined),
  assertCartInStoreMarket: jest.fn(async () => undefined),
}))
jest.mock("../../../../../modules/stripe-checkout/client", () => ({
  stripeOptionsFromEnv: () => {
    if (mockEnv.throwOther) {
      throw new Error("env unreadable")
    }
    if (mockEnv.throwLive) {
      const { LiveStripeKeyError } = jest.requireActual(
        "../../../../../modules/stripe-checkout/guard"
      )
      throw new LiveStripeKeyError("STRIPE_TEST_SECRET_KEY", ["flag_not_true"])
    }
    return { apiKey: mockEnv.apiKey, returnSecret: mockEnv.returnSecret }
  },
  createStripeClient: () => ({
    checkout: { sessions: { retrieve: async () => mockOpenSession() } },
  }),
}))

const mockFlows = { createSessions: jest.fn() }
// The price floor (AG-007-20) has its own unit and HTTP specs; here no
// store floor applies, so the route's other paths are tested alone.
jest.mock("../../../../../lib/store-pricing/price-floor", () => ({
  ...jest.requireActual("../../../../../lib/store-pricing/price-floor"),
  loadPriceFloorInput: jest.fn(async () => ({})),
  evaluatePriceFloor: jest.fn(() => null),
}))
jest.mock("@medusajs/medusa/core-flows", () => ({
  createPaymentCollectionForCartWorkflow: () => ({ run: async () => ({}) }),
  refreshPaymentCollectionForCartWorkflow: () => ({ run: async () => ({}) }),
  deletePaymentSessionsWorkflow: () => ({ run: async () => ({}) }),
  refreshCartItemsWorkflow: () => ({ run: async () => ({}) }),
  createPaymentSessionsWorkflow: () => ({
    run: (a: unknown) => mockFlows.createSessions(a),
  }),
}))

jest.mock("@medusajs/framework/utils", () => ({
  ...jest.requireActual("@medusajs/framework/utils"),
  getVariantAvailability: async () => ({ variant_1: { availability: 5 } }),
}))

const CART = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const REF = "AbCdEfGhIjKlMnOpQrStUv"
const STORE_URL = "https://store-b.example.test"
const ADDRESS = {
  first_name: "Ada",
  last_name: "Tester",
  address_1: "Teststraat 1",
  postal_code: "1012 AB",
  city: "Amsterdam",
  country_code: "nl",
}

function mockOpenSession() {
  return {
    id: "cs_test_old",
    status: "open",
    livemode: false,
    mode: "payment",
    currency: "eur",
    client_reference_id: REF,
    amount_total: 1295,
    metadata: {
      session_id: "payses_old",
      order_ref: REF,
      amount_cents: "1295",
    },
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  }
}

function cart(sessions: any[] = []): any {
  return {
    id: CART,
    email: "buyer@example.com",
    completed_at: null,
    currency_code: "eur",
    sales_channel_id: "sc_1",
    region_id: "reg_1",
    region: { currency_code: "eur", countries: [{ iso_2: "nl" }] },
    total: 12.95,
    tax_total: 2.25,
    shipping_total: 0,
    shipping_address: { ...ADDRESS },
    billing_address: { ...ADDRESS },
    items: [
      { id: "item_1", quantity: 1, variant_id: "variant_1", unit_price: 12.95 },
    ],
    shipping_methods: [{ id: "sm_1", shipping_option_id: "so_1", amount: 0 }],
    payment_collection: {
      id: "paycol_1",
      amount: 12.95,
      payment_sessions: sessions,
    },
  }
}

const variant = {
  id: "variant_1",
  sku: "SKU-1",
  manage_inventory: true,
  product: { status: "published", sales_channels: [{ id: "sc_1" }] },
  calculated_price: { calculated_amount: 12.95, currency_code: "eur" },
}

const logger = () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() })
let log = logger()
let theCart: any
let record: any
let profile: any

let heldNow = false
const heldCalls: string[] = []
const stores = {
  findStoreByChannel: jest.fn(async () => profile),
}

function scope(withStores = true) {
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: log,
    [ContainerRegistrationKeys.QUERY]: {
      graph: async (cfg: any) =>
        cfg.entity === "cart"
          ? { data: [theCart] }
          : cfg.entity === "product_variant"
            ? { data: [variant] }
            : cfg.entity === "shipping_option"
              ? {
                  data: [
                    {
                      id: "so_1",
                      service_zone: { geo_zones: [{ country_code: "nl" }] },
                    },
                  ],
                }
              : { data: [] },
    },
    [Modules.LOCKING]: {
      execute: async (_k: string, fn: () => Promise<unknown>) => fn(),
    },
    [ORDER_ACCESS_MODULE]: {
      ensureOrderRef: async () => ({ order_ref: REF }),
      findByCart: async () => record,
      setBinding: async () => undefined,
      rotateToken: async () => "token_1",
    },
    ...(withStores ? { [STORE_LAUNCH_MODULE]: stores } : {}),
    // FINAL-03: no variant is held by a margin or cost alert here.
    [PRICING_MODULE]: {
      heldVariants: async (store_id: string, ids: string[]) => {
        heldCalls.push(store_id)
        return heldNow ? ids : []
      },
    },
  }
  return {
    resolve: (k: string, opts?: { allowUnregistered?: boolean }) => {
      if (!(k in registry) && !opts?.allowUnregistered) {
        throw new Error(`not registered: ${k}`)
      }
      return registry[k]
    },
  } as any
}

async function start() {
  const r: any = { headers: {} }
  r.setHeader = (k: string, v: string) => (r.headers[k] = v)
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  await POST(
    {
      params: { cart_id: CART },
      headers: {},
      socket: { remoteAddress: "203.0.113.9" },
      publishable_key_context: { sales_channel_ids: ["sc_1"] },
      scope: scope(),
    } as any,
    r
  )
  return r
}

const logged = () =>
  Object.values(log)
    .flatMap((m) => m.mock.calls.flat())
    .join("\n")

const saved = { ...process.env }
beforeAll(() => {
  delete process.env.REDIS_URL
  process.env.START_RATE_LIMIT = "100000"
  process.env.START_IP_RATE_LIMIT = "100000"
})
afterAll(async () => {
  process.env = saved
  await closeRateLimitRedis()
})

beforeEach(() => {
  log = logger()
  mockEnv.apiKey = KEY
  mockEnv.returnSecret = undefined
  theCart = cart()
  record = null
  profile = { id: "acstore_1", storefront_url: `${STORE_URL}/` }
  stores.findStoreByChannel.mockClear()
  mockFlows.createSessions.mockReset().mockResolvedValue({
    result: {
      id: "payses_new",
      data: { checkout_url: "https://checkout.example/new" },
    },
  })
})

describe("resolveReturnBase", () => {
  it("no channel, no store module or no profile: no fields (STOREFRONT_URL)", async () => {
    expect(
      await resolveReturnBase(
        scope(),
        { id: CART, sales_channel_id: null },
        log
      )
    ).toEqual({})
    expect(
      await resolveReturnBase(
        scope(false),
        { id: CART, sales_channel_id: "sc_1" },
        log
      )
    ).toEqual({})
    profile = null
    expect(
      await resolveReturnBase(
        scope(),
        { id: CART, sales_channel_id: "sc_1" },
        log
      )
    ).toEqual({})
  })

  it("a profile: its URL without trailing slash, signed for this cart", async () => {
    const out = (await resolveReturnBase(
      scope(),
      { id: CART, sales_channel_id: "sc_1" },
      log
    )) as any
    expect(stores.findStoreByChannel).toHaveBeenCalledWith("sc_1")
    expect(out.return_base).toBe(STORE_URL)
    expect(verifyReturnBase(KEY, CART, out.return_base, out.return_sig)).toBe(
      true
    )
  })

  it.each([
    "javascript:alert(1)",
    "ftp://store.example",
    "http://store.example",
    "https://store.example/?next=x",
    "",
  ])("refuses the store URL %p and logs IDs only", async (url) => {
    profile = { id: "acstore_1", storefront_url: url }
    await expect(
      resolveReturnBase(scope(), { id: CART, sales_channel_id: "sc_1" }, log)
    ).rejects.toBeInstanceOf(StoreReturnUrlError)
    const line = log.warn.mock.calls.flat().join("\n")
    expect(line).toContain("start.return_url_invalid")
    expect(line).toContain(CART)
    expect(line).toContain("acstore_1")
    if (url) expect(line).not.toContain(url)
  })

  it("signs with the dedicated secret when set, not the Stripe key (AG-007-17)", async () => {
    const secret = "s".repeat(32)
    mockEnv.returnSecret = secret
    const out = (await resolveReturnBase(
      scope(),
      { id: CART, sales_channel_id: "sc_1" },
      log
    )) as any
    expect(
      verifyReturnBase(secret, CART, out.return_base, out.return_sig)
    ).toBe(true)
    expect(verifyReturnBase(KEY, CART, out.return_base, out.return_sig)).toBe(
      false
    )
  })

  it("fails without a Stripe key", async () => {
    mockEnv.apiKey = undefined
    await expect(
      resolveReturnBase(scope(), { id: CART, sales_channel_id: "sc_1" }, log)
    ).rejects.toThrow(/not configured/)
  })
})

describe("resolveReturnBase with a live key (B115-02)", () => {
  // Fake live key, built by concatenation so no scanner sees a literal.
  const LIVE = "sk_" + "live_" + "unit_fake"
  const POLICY = {
    AC_ALLOW_LIVE_PAYMENTS: "true",
    AC_LIVE_PAYMENT_STORES: "acstore_1",
    NODE_ENV: "production",
    AC_ENVIRONMENT: "production",
  }
  const saved: Record<string, string | undefined> = {}
  const setEnv = (vars: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(vars)) {
      if (!(k in saved)) saved[k] = process.env[k]
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
      delete saved[k]
    }
  })

  afterEach(() => {
    mockEnv.throwLive = false
    mockEnv.throwOther = false
  })

  it("B121-06: any other error is rethrown unchanged, never turned into a 409", async () => {
    mockEnv.throwOther = true
    await expect(
      resolveReturnBase(scope(), { id: CART, sales_channel_id: "sc_1" }, log)
    ).rejects.toThrow("env unreadable")
    const line = log.warn.mock.calls.flat().join("\n")
    expect(line).not.toContain("start.live_payments_refused")
  })

  it("B119-10: even a listed store with the full policy is refused while payment paths are TEST-only", async () => {
    mockEnv.apiKey = LIVE
    setEnv(POLICY)
    await expect(
      resolveReturnBase(scope(), { id: CART, sales_channel_id: "sc_1" }, log)
    ).rejects.toBeInstanceOf(StoreReturnUrlError)
    const line = log.warn.mock.calls.flat().join("\n")
    expect(line).toContain("start.live_payments_refused")
  })

  it("IR-W2-101 L1: a key refused by stripeOptionsFromEnv is a 409 with the log line, not a 500", async () => {
    mockEnv.throwLive = true
    await expect(
      resolveReturnBase(scope(), { id: CART, sales_channel_id: "sc_1" }, log)
    ).rejects.toBeInstanceOf(StoreReturnUrlError)
    const line = log.warn.mock.calls.flat().join("\n")
    expect(line).toContain("start.live_payments_refused")
    expect(line).not.toContain("unit_fake")
  })

  it.each([
    ["store not listed", { AC_LIVE_PAYMENT_STORES: "acstore_other" }],
    ["flag off", { AC_ALLOW_LIVE_PAYMENTS: undefined }],
    ["staging", { AC_ENVIRONMENT: "staging" }],
  ])(
    "refuses checkout start: %s (409, IDs only in the log)",
    async (_n, over) => {
      mockEnv.apiKey = LIVE
      setEnv({ ...POLICY, ...over })
      await expect(
        resolveReturnBase(scope(), { id: CART, sales_channel_id: "sc_1" }, log)
      ).rejects.toBeInstanceOf(StoreReturnUrlError)
      const line = log.warn.mock.calls.flat().join("\n")
      expect(line).toContain("start.live_payments_refused")
      expect(line).not.toContain("unit_fake")
    }
  )

  it("the demo store (no profile) never pays live", async () => {
    mockEnv.apiKey = LIVE
    setEnv(POLICY)
    await expect(
      resolveReturnBase(scope(), { id: CART, sales_channel_id: null }, log)
    ).rejects.toBeInstanceOf(StoreReturnUrlError)
    profile = null
    await expect(
      resolveReturnBase(scope(), { id: CART, sales_channel_id: "sc_1" }, log)
    ).rejects.toBeInstanceOf(StoreReturnUrlError)
  })

  it("a test key ignores the store list", async () => {
    setEnv({ AC_LIVE_PAYMENT_STORES: undefined })
    const out = (await resolveReturnBase(
      scope(),
      { id: CART, sales_channel_id: "sc_1" },
      log
    )) as any
    expect(out.return_base).toBe(STORE_URL)
  })
})

describe("start route", () => {
  it("passes the signed store URL to the new payment session", async () => {
    const r = await start()
    expect(r.code).toBe(200)
    const data = mockFlows.createSessions.mock.calls[0][0].input.data
    expect(data.return_base).toBe(STORE_URL)
    expect(verifyReturnBase(KEY, CART, data.return_base, data.return_sig)).toBe(
      true
    )
  })

  it("FINAL-03: a held variant (open margin or cost alert) stops checkout start", async () => {
    heldNow = true
    try {
      const r = await start()
      // the same answer as any unavailable item (CheckoutError default 400)
      expect(r.code).toBe(400)
      expect(r.body.code).toBe("item_unavailable")
      expect(mockFlows.createSessions).not.toHaveBeenCalled()
      expect(heldCalls[heldCalls.length - 1]).toBe(profile.id)
    } finally {
      heldNow = false
    }
  })

  it("an invalid store URL: 409 store_misconfigured, no session", async () => {
    profile = { id: "acstore_1", storefront_url: "javascript:alert(1)" }
    const r = await start()
    expect(r.code).toBe(409)
    expect(r.body.code).toBe("store_misconfigured")
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
  })

  const stored = (data: Record<string, unknown>) => ({
    id: "payses_old",
    provider_id: "pp_stripe-checkout_stripe-checkout",
    status: "pending",
    amount: 12.95,
    data: {
      checkout_session_id: "cs_test_old",
      checkout_url: "https://checkout.example/old",
      order_ref: REF,
      amount_cents: 1295,
      ...data,
    },
  })

  it.each([
    ["same store URL", { return_base: STORE_URL }, true],
    ["another store URL", { return_base: "https://old.example.test" }, false],
    ["a session from before the store had a profile", {}, false],
  ])("reuse with %s: %p", async (_name, data, reused) => {
    theCart = cart([stored(data)])
    record = {
      binding_hash: bindingHash(theCart),
      bound_session_id: "payses_old",
    }
    const r = await start()
    expect(r.code).toBe(200)
    expect(r.body.checkout_url).toBe(
      reused ? "https://checkout.example/old" : "https://checkout.example/new"
    )
    expect(logged().includes("return_url_changed")).toBe(!reused)
  })

  it("demo store (no profile) still reuses a session without a store URL", async () => {
    profile = null
    theCart = cart([stored({})])
    record = {
      binding_hash: bindingHash(theCart),
      bound_session_id: "payses_old",
    }
    const r = await start()
    expect(r.body.checkout_url).toBe("https://checkout.example/old")
  })
})
