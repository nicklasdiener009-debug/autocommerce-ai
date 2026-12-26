import {
  ContainerRegistrationKeys,
  flattenObjectToKeyValuePairs,
  isPresent,
  Modules,
} from "@medusajs/framework/utils"
import { POST } from "../store/ac/checkout/[cart_id]/start/route"
import { bindingHash } from "../../lib/checkout/cart-binding"
import { CheckoutError } from "../store/ac/validation"
import { ORDER_ACCESS_MODULE } from "../../modules/order-access"
import { PAYMENT_PENDING_MESSAGE } from "../../modules/stripe-checkout/errors"
import { closeRateLimitRedis } from "../../lib/rate-limit/redis"
import { assertCartInStoreMarket } from "../../lib/checkout/store-active"
import { evaluatePriceFloor } from "../../lib/store-pricing/price-floor"
import { heldVariantIds } from "../../lib/store-pricing/margin-hold"

/**
 * R-032: the checkout start route's error and fallback branches, with Medusa's
 * workflows, Query and Stripe replaced by fakes. The HTTP integration suite
 * runs the same route against Medusa, Postgres, Redis and a Stripe fixture.
 */

const mockFlows = {
  createCollection: jest.fn(),
  deleteSessions: jest.fn(),
  refreshItems: jest.fn(),
  refresh: jest.fn(),
  createSessions: jest.fn(),
}
// The price floor (AG-007-20) has its own unit and HTTP specs; here no
// store floor applies, so the route's other paths are tested alone.
jest.mock("../../lib/store-pricing/price-floor", () => ({
  ...jest.requireActual("../../lib/store-pricing/price-floor"),
  loadPriceFloorInput: jest.fn(async () => ({})),
  evaluatePriceFloor: jest.fn(() => null),
}))
// The paused/archived store check (AG-014-02) has its own unit test
// (lib/checkout/__tests__/store-active.unit.spec.ts); here every store is open.
jest.mock("../../lib/checkout/store-active", () => ({
  assertStoreActive: jest.fn(async () => undefined),
  assertCartInStoreMarket: jest.fn(async () => undefined),
}))
// The FINAL-03 margin hold has its own tests (store-pricing.unit.spec.ts and
// the HTTP pricing spec); here nothing is held unless a test says so.
jest.mock("../../lib/store-pricing/margin-hold", () => ({
  heldVariantIds: jest.fn(async () => new Set<string>()),
}))
jest.mock("@medusajs/medusa/core-flows", () => ({
  createPaymentCollectionForCartWorkflow: () => ({
    run: (a: unknown) => mockFlows.createCollection(a),
  }),
  refreshPaymentCollectionForCartWorkflow: () => ({
    run: (a: unknown) => mockFlows.refresh(a),
  }),
  deletePaymentSessionsWorkflow: () => ({
    run: (a: unknown) => mockFlows.deleteSessions(a),
  }),
  refreshCartItemsWorkflow: () => ({
    run: (a: unknown) => mockFlows.refreshItems(a),
  }),
  createPaymentSessionsWorkflow: () => ({
    run: (a: unknown) => mockFlows.createSessions(a),
  }),
}))

const mockStripe = { configured: true, retrieve: jest.fn() }
jest.mock("../../modules/stripe-checkout/client", () => ({
  stripeOptionsFromEnv: () => ({}),
  createStripeClient: () =>
    mockStripe.configured
      ? {
          checkout: {
            sessions: {
              retrieve: (...a: unknown[]) => mockStripe.retrieve(...a),
            },
          },
        }
      : null,
}))

const mockAvailability = jest.fn()
jest.mock("@medusajs/framework/utils", () => ({
  ...jest.requireActual("@medusajs/framework/utils"),
  getVariantAvailability: (...a: unknown[]) => mockAvailability(...a),
}))

const CART = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const REF = "AbCdEfGhIjKlMnOpQrStUv"
const PROVIDER = "pp_stripe-checkout_stripe-checkout"
const ADDRESS = {
  first_name: "Ada",
  last_name: "Tester",
  address_1: "Teststraat 1",
  postal_code: "1012 AB",
  city: "Amsterdam",
  country_code: "nl",
}

function validCart(over: Record<string, any> = {}): any {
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
    payment_collection: { id: "paycol_1", amount: 12.95, payment_sessions: [] },
    ...over,
  }
}

function variant(over: Record<string, any> = {}) {
  return {
    id: "variant_1",
    sku: "SKU-1",
    manage_inventory: true,
    product: { status: "published", sales_channels: [{ id: "sc_1" }] },
    calculated_price: { calculated_amount: 12.95, currency_code: "eur" },
    ...over,
  }
}

/** A stored Stripe payment session that start could reuse. */
function storedSession(over: Record<string, any> = {}) {
  return {
    id: "payses_old",
    provider_id: PROVIDER,
    status: "pending",
    amount: 12.95,
    data: {
      checkout_session_id: "cs_test_old",
      checkout_url: "https://checkout.example/old",
      order_ref: REF,
      amount_cents: 1295,
    },
    ...over,
  }
}

function openCheckoutSession(over: Record<string, any> = {}) {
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
    ...over,
  }
}

type World = {
  shippingOptions: any[]
  carts: any[]
  variants: any[]
  record: any
  logger: Record<string, jest.Mock>
  orderAccess: Record<string, jest.Mock>
  promotion: { listPromotions: jest.Mock; listCampaignBudgetUsages: jest.Mock }
}

let world: World

/** Each cart read returns the next entry of `carts` (the last one repeats). */
function setup(carts: any[] = [validCart()], variants = [variant()]) {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  world = {
    carts,
    variants,
    shippingOptions: [
      { id: "so_1", service_zone: { geo_zones: [{ country_code: "nl" }] } },
    ],
    record: null,
    logger,
    orderAccess: {
      ensureOrderRef: jest.fn(async () => ({ order_ref: REF })),
      findByCart: jest.fn(async () => world.record),
      setBinding: jest.fn(async () => undefined),
      rotateToken: jest.fn(async () => "token_1"),
    },
    promotion: {
      listPromotions: jest.fn(async () => []),
      listCampaignBudgetUsages: jest.fn(async () => []),
    },
  }
}

let cartReads = 0
const query = {
  graph: jest.fn(async (cfg: any) => {
    if (cfg.entity === "cart") {
      const c = world.carts[Math.min(cartReads, world.carts.length - 1)]
      cartReads += 1
      return { data: c ? [c] : [] }
    }
    if (cfg.entity === "product_variant") {
      return { data: world.variants }
    }
    if (cfg.entity === "shipping_option") {
      return { data: world.shippingOptions }
    }
    return { data: [] }
  }),
}

// B158-05: other live checkouts holding a promotion code (none by default).
const pg = { raw: jest.fn(async (..._a: unknown[]) => ({ rows: [] as any[] })) }
const lockKeys: unknown[] = []

function req(cartId = CART, ip = "203.0.113.9") {
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: world.logger,
    [ContainerRegistrationKeys.QUERY]: query,
    [ContainerRegistrationKeys.PG_CONNECTION]: pg,
    [Modules.LOCKING]: {
      execute: async (k: unknown, fn: () => Promise<unknown>) => {
        lockKeys.push(k)
        return fn()
      },
    },
    [ORDER_ACCESS_MODULE]: world.orderAccess,
    [Modules.PROMOTION]: world.promotion,
  }
  return {
    params: { cart_id: cartId },
    headers: {},
    socket: { remoteAddress: ip },
    publishable_key_context: { sales_channel_ids: ["sc_1"] },
    scope: { resolve: (k: string) => registry[k] },
  } as any
}

function res() {
  const r: any = { headers: {} as Record<string, string> }
  r.setHeader = (k: string, v: string) => (r.headers[k] = v)
  r.status = (c: number) => ((r.code = c), r)
  r.json = (b: unknown) => ((r.body = b), r)
  return r
}

async function start(cartId = CART, ip?: string) {
  const r = res()
  await POST(req(cartId, ip), r)
  return r
}

const logs = () =>
  Object.values(world.logger)
    .flatMap((m) => m.mock.calls.flat())
    .join("\n")

const saved = { ...process.env }

beforeAll(() => {
  delete process.env.REDIS_URL
  process.env.START_RATE_LIMIT = "100000"
  process.env.START_IP_RATE_LIMIT = "100000"
  // B135-03 per-buyer limiter: same e-mail across the whole spec, so lift it like the others
  process.env.START_EMAIL_RATE_LIMIT = "100000"
})

afterAll(async () => {
  process.env = saved
  await closeRateLimitRedis()
})

beforeEach(() => {
  query.graph.mockClear()
  cartReads = 0
  mockStripe.configured = true
  mockStripe.retrieve.mockReset().mockResolvedValue(openCheckoutSession())
  mockAvailability
    .mockReset()
    .mockResolvedValue({ variant_1: { availability: 5 } })
  mockFlows.createCollection.mockReset().mockResolvedValue({})
  mockFlows.refresh.mockReset().mockResolvedValue({})
  mockFlows.deleteSessions.mockReset().mockResolvedValue({})
  mockFlows.refreshItems.mockReset().mockResolvedValue({})
  mockFlows.createSessions.mockReset().mockResolvedValue({
    result: {
      id: "payses_new",
      data: { checkout_url: "https://checkout.example/new" },
    },
  })
  setup()
})

describe("start: success paths", () => {
  it("creates the payment collection, a session, binds it and rotates the token", async () => {
    const created = validCart()
    setup([validCart({ payment_collection: null }), created])
    const r = await start()
    expect(r.code).toBe(200)
    expect(r.body).toEqual({
      checkout_url: "https://checkout.example/new",
      order_ref: REF,
      access_token: "token_1",
    })
    expect(mockFlows.createCollection).toHaveBeenCalledWith({
      input: { cart_id: CART },
    })
    expect(mockFlows.createSessions.mock.calls[0][0].input).toMatchObject({
      payment_collection_id: "paycol_1",
      provider_id: PROVIDER,
      data: { cart_id: CART, order_ref: REF, locale: "nl" },
    })
    expect(world.orderAccess.setBinding).toHaveBeenCalledWith(
      CART,
      "payses_new",
      bindingHash(validCart({ payment_collection: null }))
    )
    expect(logs()).toContain("start.created")
  })

  it("refreshes a payment collection whose amount is stale", async () => {
    setup([
      validCart({
        payment_collection: { id: "paycol_1", amount: 5, payment_sessions: [] },
      }),
    ])
    expect((await start()).code).toBe(200)
    expect(mockFlows.refresh).toHaveBeenCalledTimes(1)
    expect(mockFlows.createCollection).not.toHaveBeenCalled()
  })

  it("reuses an open, bound session without creating one", async () => {
    const cart = validCart({
      payment_collection: {
        id: "paycol_1",
        amount: 12.95,
        payment_sessions: [storedSession()],
      },
    })
    setup([cart])
    world.record = {
      binding_hash: bindingHash(cart),
      bound_session_id: "payses_old",
    }
    const r = await start()
    expect(r.code).toBe(200)
    expect(r.body.checkout_url).toBe("https://checkout.example/old")
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
    expect(world.orderAccess.rotateToken).toHaveBeenCalledWith(CART)
    expect(logs()).toContain("start.reused")
  })

  it.each([
    [
      "the binding changed",
      { binding_hash: "0".repeat(64), bound_session_id: "payses_old" },
      {},
      "binding_changed",
    ],
    ["no binding record", null, {}, "binding_changed"],
    ["Stripe shows it expired", "bound", { status: "expired" }, "not_open"],
    [
      "Stripe shows another amount",
      "bound",
      { amount_total: 1 },
      "amount_mismatch",
    ],
    [
      "Stripe shows a livemode session",
      "bound",
      { livemode: true },
      "unexpected_session",
    ],
    [
      "it expires soon",
      "bound",
      { expires_at: Math.floor(Date.now() / 1000) + 60 },
      "expires_soon",
    ],
  ])(
    "does not reuse when %s, creates a new session",
    async (_n, record, csOver, reason) => {
      const cart = validCart({
        payment_collection: {
          id: "paycol_1",
          amount: 12.95,
          payment_sessions: [storedSession()],
        },
      })
      setup([cart])
      world.record =
        record === "bound"
          ? { binding_hash: bindingHash(cart), bound_session_id: "payses_old" }
          : record
      mockStripe.retrieve.mockResolvedValue(openCheckoutSession(csOver))
      const r = await start()
      expect(r.code).toBe(200)
      expect(r.body.checkout_url).toBe("https://checkout.example/new")
      expect(logs()).toContain(`reason=${reason}`)
    }
  )
})

describe("start: validation codes", () => {
  const variants = (over: Record<string, any>) => [variant(over)]
  it.each<[string, any, any[] | undefined, string, (RegExp | string)?, any[]?]>(
    [
      ["no cart", null, undefined, "invalid_cart"],
      [
        "another sales channel",
        validCart({ sales_channel_id: "sc_other" }),
        undefined,
        "invalid_cart",
      ],
      [
        "completed",
        validCart({ completed_at: "2026-11-27" }),
        undefined,
        "cart_completed",
      ],
      [
        "a region with two countries",
        validCart({
          region: {
            currency_code: "eur",
            countries: [{ iso_2: "nl" }, { iso_2: "de" }],
          },
        }),
        undefined,
        "unsupported_country",
      ],
      [
        "an unsupported country",
        validCart({
          region: { currency_code: "eur", countries: [{ iso_2: "fr" }] },
        }),
        undefined,
        "unsupported_country",
      ],
      [
        "a USD cart",
        validCart({ currency_code: "usd" }),
        undefined,
        "unsupported_country",
      ],
      [
        "a USD region",
        validCart({
          region: { currency_code: "usd", countries: [{ iso_2: "nl" }] },
        }),
        undefined,
        "unsupported_country",
      ],
      [
        "no region",
        validCart({ region: null }),
        undefined,
        "unsupported_country",
      ],
      ["no items", validCart({ items: [] }), undefined, "invalid_cart"],
      ["no email", validCart({ email: null }), undefined, "missing_field"],
      [
        "a bad email",
        validCart({ email: "not-an-email" }),
        undefined,
        "invalid_email",
      ],
      [
        "no shipping address",
        validCart({ shipping_address: null }),
        undefined,
        "missing_field",
      ],
      [
        "a bad billing address",
        validCart({ billing_address: { ...ADDRESS, postal_code: "99" } }),
        undefined,
        "invalid_address",
        /^Billing: /,
      ],
      [
        "billing in another country",
        validCart({ billing_address: { ...ADDRESS, country_code: "de" } }),
        undefined,
        "unsupported_country",
        /^Billing: /,
      ],
      [
        "billing differs",
        validCart({ billing_address: { ...ADDRESS, city: "Utrecht" } }),
        undefined,
        "invalid_address",
      ],
      [
        "a line without variant",
        validCart({ items: [{ id: "i", quantity: 1, unit_price: 1 }] }),
        undefined,
        "item_unavailable",
      ],
      [
        "quantity 0",
        validCart({
          items: [
            { id: "i", quantity: 0, variant_id: "variant_1", unit_price: 1 },
          ],
        }),
        undefined,
        "item_unavailable",
        /quantity/,
      ],
      [
        "quantity 11",
        validCart({
          items: [
            { id: "i", quantity: 11, variant_id: "variant_1", unit_price: 1 },
          ],
        }),
        undefined,
        "item_unavailable",
        /quantity/,
      ],
      [
        "quantity 1.5",
        validCart({
          items: [
            { id: "i", quantity: 1.5, variant_id: "variant_1", unit_price: 1 },
          ],
        }),
        undefined,
        "item_unavailable",
        /quantity/,
      ],
      [
        "a line without price",
        validCart({
          items: [
            { id: "i", quantity: 1, variant_id: "variant_1", unit_price: null },
          ],
        }),
        undefined,
        "item_unavailable",
        /no price/,
      ],
      ["a deleted variant", undefined, [], "item_unavailable"],
      ["no SKU", undefined, variants({ sku: null }), "item_unavailable"],
      [
        "a draft product",
        undefined,
        variants({
          product: { status: "draft", sales_channels: [{ id: "sc_1" }] },
        }),
        "item_unavailable",
      ],
      [
        "a product outside the channel",
        undefined,
        variants({
          product: { status: "published", sales_channels: [{ id: "sc_2" }] },
        }),
        "item_unavailable",
      ],
      [
        "no calculated price",
        undefined,
        variants({
          calculated_price: { calculated_amount: null, currency_code: "eur" },
        }),
        "item_unavailable",
      ],
      [
        "a USD price",
        undefined,
        variants({
          calculated_price: { calculated_amount: 1, currency_code: "usd" },
        }),
        "item_unavailable",
      ],
      [
        "unmanaged inventory",
        undefined,
        variants({ manage_inventory: false }),
        "item_unavailable",
      ],
      [
        "no shipping method",
        validCart({ shipping_methods: [] }),
        undefined,
        "no_shipping_method",
      ],
      [
        "a shipping option of another country's zone",
        validCart(),
        undefined,
        "no_shipping_method",
        "The shipping method is not available for this country",
        [{ id: "so_1", service_zone: { geo_zones: [{ country_code: "de" }] } }],
      ],
      [
        "a shipping option without a service zone",
        validCart(),
        undefined,
        "no_shipping_method",
        "The shipping method is not available for this country",
        [{ id: "so_1" }],
      ],
      [
        "a geo zone without a country code",
        validCart(),
        undefined,
        "no_shipping_method",
        "The shipping method is not available for this country",
        [{ id: "so_1", service_zone: { geo_zones: [{}] } }],
      ],
      [
        "a zone entry without a country",
        validCart(),
        undefined,
        "no_shipping_method",
        "The shipping method is not available for this country",
        [{ id: "so_1", service_zone: { geo_zones: [null, {}] } }],
      ],
      [
        "an unknown shipping option",
        validCart(),
        undefined,
        "no_shipping_method",
        "The shipping method is not available for this country",
        [],
      ],
      [
        "a shipping method without option",
        validCart({ shipping_methods: [{ id: "sm" }] }),
        undefined,
        "no_shipping_method",
      ],
    ]
  )("%s -> 400 %s", async (...row) => {
    // rest parameter: rows without a message must not get Jest's `done`
    const [, cart, vs, code, message, options] = row as any[]
    setup([cart === undefined ? validCart() : cart], vs ?? [variant()])
    if (options) world.shippingOptions = options
    const r = await start()
    expect(r.code).toBe(400)
    expect(r.body.code).toBe(code)
    if (message) {
      expect(r.body.message).toMatch(message)
    }
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  })

  it("a held variant (FINAL-03 margin hold) refuses start with item_unavailable; nothing is started", async () => {
    setup([validCart()])
    ;(heldVariantIds as jest.Mock).mockResolvedValueOnce(new Set(["variant_1"]))
    const r = await start()
    expect(r.code).toBe(400)
    expect(r.body.code).toBe("item_unavailable")
    expect((heldVariantIds as jest.Mock).mock.lastCall?.[2]).toEqual([
      "variant_1",
    ])
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  })

  it("a failed hold read refuses start (fail closed); nothing is started", async () => {
    setup([validCart()])
    ;(heldVariantIds as jest.Mock).mockRejectedValueOnce(new Error("db down"))
    const r = await start()
    expect(r.code).toBe(500)
    expect(r.body.code).toBe("unexpected")
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  })

  it("two lines of one variant count together against stock", async () => {
    setup([
      validCart({
        items: [
          { id: "a", quantity: 3, variant_id: "variant_1", unit_price: 1 },
          { id: "b", quantity: 3, variant_id: "variant_1", unit_price: 1 },
        ],
      }),
    ])
    const r = await start()
    expect(r.body.code).toBe("item_unavailable")
    mockAvailability.mockResolvedValue({})
    setup([validCart()])
    expect((await start()).body.code).toBe("item_unavailable")
  })

  it("a cart priced below the store price is refused with the documented code, and nothing is started", async () => {
    setup([validCart()])
    ;(evaluatePriceFloor as jest.Mock).mockReturnValueOnce({
      reason: "below_store_price",
    })
    const r = await start()
    expect(r.code).toBe(409)
    expect(r.body.code).toBe("below_store_price")
    expect(r.body.message).toMatch(/cannot be sold at this price/)
    expect(JSON.stringify(world.logger.warn.mock.calls)).toContain(
      "start.below_store_price"
    )
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  })

  describe("promotion usage limit (B126-02, decision F1)", () => {
    const promoCart = () =>
      validCart({
        items: [
          {
            id: "item_1",
            quantity: 1,
            variant_id: "variant_1",
            unit_price: 12.95,
            adjustments: [{ code: "TENOFF", amount: 1 }],
          },
        ],
      })

    it("a promotion with no use left is refused before payment", async () => {
      setup([promoCart()])
      world.promotion.listPromotions.mockResolvedValue([
        { id: "promo_1", code: "TENOFF", limit: 5, used: 5 },
      ])
      const r = await start()
      expect(r.code).toBe(409)
      expect(r.body.code).toBe("promotion_limit_reached")
      expect(r.body.message).toMatch(/usage limit/)
      expect(world.promotion.listPromotions).toHaveBeenCalledWith(
        { code: ["TENOFF"] },
        expect.anything()
      )
      const line = JSON.stringify(world.logger.info.mock.calls)
      expect(line).toContain("start.promotion_limit_reached")
      expect(line).toContain("promo_1")
      expect(mockFlows.createSessions).not.toHaveBeenCalled()
      expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
    })

    it("the last use left still starts checkout", async () => {
      setup([promoCart()])
      world.promotion.listPromotions.mockResolvedValue([
        { id: "promo_1", code: "TENOFF", limit: 5, used: 4 },
      ])
      const r = await start()
      expect(r.body.code).not.toBe("promotion_limit_reached")
      expect(world.promotion.listPromotions).toHaveBeenCalled()
    })

    it("uses held by other live checkouts count against the limit (B158-05)", async () => {
      setup([promoCart()])
      lockKeys.length = 0
      pg.raw.mockClear()
      pg.raw.mockResolvedValueOnce({ rows: [{ code: "TENOFF", n: "2" }] })
      world.promotion.listPromotions.mockResolvedValue([
        { id: "promo_1", code: "TENOFF", limit: 5, used: 3 },
      ])
      const r = await start()
      expect([r.code, r.body.code]).toEqual([409, "promotion_limit_reached"])
      expect(mockFlows.createSessions).not.toHaveBeenCalled()
      // The count excludes this cart and runs under the code's lock.
      const bindings = pg.raw.mock.calls[0][1] as unknown[]
      expect(bindings.slice(0, 3)).toEqual(["TENOFF", "TENOFF", CART])
      expect(lockKeys).toContainEqual(["ac-promo-hold:TENOFF"])
    })

    it("one use left after held checkouts still starts (B158-05)", async () => {
      setup([promoCart()])
      pg.raw.mockResolvedValueOnce({ rows: [{ code: "TENOFF", n: 1 }] })
      world.promotion.listPromotions.mockResolvedValue([
        { id: "promo_1", code: "TENOFF", limit: 5, used: 3 },
      ])
      const r = await start()
      expect(r.body.code).not.toBe("promotion_limit_reached")
    })

    it("a cart without promotion codes reads no counters", async () => {
      setup([validCart()])
      await start()
      expect(world.promotion.listPromotions).not.toHaveBeenCalled()
    })
  })

  it("a malformed cart id is refused before any read", async () => {
    const r = await start("cart_../../x")
    expect(r.code).toBe(400)
    expect(r.body.code).toBe("invalid_cart")
    expect(query.graph).not.toHaveBeenCalledWith(
      expect.objectContaining({ filters: { id: "cart_../../x" } })
    )
  })

  it("a zero total is refused: nothing to pay", async () => {
    setup([
      validCart({
        total: 0,
        payment_collection: { id: "p", amount: 0, payment_sessions: [] },
      }),
    ])
    const r = await start()
    expect(r.body).toEqual({ code: "invalid_cart", message: "Nothing to pay" })
  })
})

describe("start: the line price must still be the current price", () => {
  const priced = (calculated_amount: unknown, currency_code = "eur") => [
    variant({ calculated_price: { calculated_amount, currency_code } }),
  ]
  const withSession = (over: Record<string, any> = {}) =>
    validCart({
      payment_collection: {
        id: "paycol_1",
        amount: 12.95,
        payment_sessions: [storedSession()],
      },
      ...over,
    })
  const expectNothingHandedOut = () => {
    expect(mockFlows.createCollection).not.toHaveBeenCalled()
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
    expect(world.orderAccess.setBinding).not.toHaveBeenCalled()
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  }

  it.each([
    ["went up", 14.95],
    ["went down", 9.95],
    ["differs by one cent", 12.96],
  ])("the price %s: 409 price_changed, cart repriced", async (_n, amount) => {
    setup([validCart()], priced(amount))
    const r = await start()
    expect(r.code).toBe(409)
    expect(r.body).toEqual({
      code: "price_changed",
      message: expect.not.stringMatching(/\d/),
    })
    expect(mockFlows.refreshItems).toHaveBeenCalledWith({
      input: { cart_id: CART, force_refresh: true },
    })
    expect(mockFlows.deleteSessions).not.toHaveBeenCalled()
    expect(logs()).toContain(`start.price_changed cart_id=${CART}`)
    expectNothingHandedOut()
  })

  it("a first start without a payment collection is repriced too", async () => {
    setup([validCart({ payment_collection: null })], priced(14.95))
    expect((await start()).body.code).toBe("price_changed")
    expect(mockFlows.deleteSessions).not.toHaveBeenCalled()
    expect(mockFlows.refreshItems).toHaveBeenCalledTimes(1)
    expectNothingHandedOut()
  })

  it("an open session is deleted before the cart is repriced", async () => {
    const cart = withSession()
    setup([cart], priced(14.95))
    world.record = {
      binding_hash: bindingHash(cart),
      bound_session_id: "payses_old",
    }
    const r = await start()
    expect(r.body.code).toBe("price_changed")
    expect(mockFlows.deleteSessions).toHaveBeenCalledWith({
      input: { ids: ["payses_old"] },
    })
    expect(mockFlows.deleteSessions.mock.invocationCallOrder[0]).toBeLessThan(
      mockFlows.refreshItems.mock.invocationCallOrder[0]
    )
    expectNothingHandedOut()
  })

  it("a paid session wins: 409 payment_pending, nothing deleted or repriced", async () => {
    setup([withSession()], priced(14.95))
    mockStripe.retrieve.mockResolvedValue(
      openCheckoutSession({ status: "complete", payment_status: "paid" })
    )
    const r = await start()
    expect(r.code).toBe(409)
    expect(r.body.code).toBe("payment_pending")
    expect(mockFlows.deleteSessions).not.toHaveBeenCalled()
    expect(mockFlows.refreshItems).not.toHaveBeenCalled()
    expectNothingHandedOut()
  })

  it.each(["deleteSessions", "refreshItems"] as const)(
    "%s fails: 500, nothing handed out",
    async (flow) => {
      setup([withSession()], priced(14.95))
      mockFlows[flow].mockRejectedValue(new Error("down"))
      const r = await start()
      expect(r.code).toBe(500)
      if (flow === "deleteSessions") {
        expect(mockFlows.refreshItems).not.toHaveBeenCalled()
      }
      expectNothingHandedOut()
    }
  )

  it("the retry with the repriced cart starts checkout", async () => {
    const repriced = validCart({
      total: 14.95,
      items: [
        {
          id: "item_1",
          quantity: 1,
          variant_id: "variant_1",
          unit_price: 14.95,
        },
      ],
      payment_collection: {
        id: "paycol_1",
        amount: 14.95,
        payment_sessions: [],
      },
    })
    setup([validCart(), repriced], priced(14.95))
    expect((await start()).code).toBe(409)
    expect((await start()).code).toBe(200)
    expect(mockFlows.refreshItems).toHaveBeenCalledTimes(1)
  })

  it("equal amounts in another number form are not a change", async () => {
    setup([validCart()], priced("12.950"))
    expect((await start()).code).toBe(200)
    expect(mockFlows.refreshItems).not.toHaveBeenCalled()
  })

  it("prices every line with Medusa's cart pricing context and its own quantity", async () => {
    const cart = validCart({
      locale: "nl-NL",
      item_total: 38.85,
      customer_id: "cus_1",
      customer: { id: "cus_1", groups: [{ id: "cusgroup_1" }] },
      items: [
        { id: "a", quantity: 1, variant_id: "variant_1", unit_price: 12.95 },
        { id: "b", quantity: 2, variant_id: "variant_1", unit_price: 12.95 },
      ],
    })
    setup([cart])
    expect((await start()).code).toBe(200)
    const contexts = query.graph.mock.calls
      .map(([cfg]) => cfg.context?.calculated_price)
      .filter((c) => c?.quantity !== undefined)
    expect(contexts.map((c) => c.quantity)).toEqual([1, 2])
    expect(contexts[0]).toMatchObject({
      sales_channel_id: "sc_1",
      currency_code: "eur",
      region_id: "reg_1",
      shipping_address: {
        city: "Amsterdam",
        country_code: "nl",
        postal_code: "1012 AB",
      },
      item_total: 38.85,
      total: 12.95,
      locale: "nl-NL",
      email: "buyer@example.com",
      customer_id: "cus_1",
      customer: { id: "cus_1", groups: [{ id: "cusgroup_1" }] },
    })
  })

  /** Calculated price depends on the pricing context, as in Medusa. */
  async function withPriceFor(
    price: (context: any) => unknown,
    run: () => Promise<void>
  ) {
    const plain = query.graph.getMockImplementation()!
    query.graph.mockImplementation(async (cfg: any) => {
      const context = cfg.context?.calculated_price
      return context?.quantity === undefined
        ? plain(cfg)
        : { data: priced(price(context)) }
    })
    try {
      await run()
    } finally {
      query.graph.mockImplementation(plain)
    }
  }

  it("loads the region and customer fields of Medusa's forced refresh", async () => {
    await start()
    const cartQuery = query.graph.mock.calls.find(
      ([cfg]) => cfg.entity === "cart"
    )![0]
    expect(cartQuery.fields).toEqual(
      expect.arrayContaining(["region.*", "customer.*", "customer.groups.*"])
    )
  })

  it("the context has the region, without countries, and more than 10 values", async () => {
    setup([
      validCart({
        item_total: 12.95,
        region: {
          id: "reg_1",
          name: "Nederland",
          currency_code: "eur",
          automatic_taxes: true,
          countries: [{ iso_2: "nl" }],
        },
      }),
    ])
    expect((await start()).code).toBe(200)
    const context = query.graph.mock.calls
      .map(([cfg]) => cfg.context?.calculated_price)
      .find((c) => c?.quantity !== undefined)
    expect(context.region).toEqual({
      id: "reg_1",
      name: "Nederland",
      currency_code: "eur",
      automatic_taxes: true,
    })
    // Counted as Medusa's PricingRepository does.
    const { quantity: _q, currency_code: _c, ...rules } = context
    const present = Object.values(flattenObjectToKeyValuePairs(rules)).filter(
      (v) => isPresent(v)
    )
    expect(present.length).toBeGreaterThan(10)
  })

  it.each([
    ["a member keeps the group price", "cusgroup_vip", 9.95, 200],
    ["a member with the old base price", "cusgroup_vip", 12.95, 409],
    ["a non-member with the group price", "cusgroup_other", 9.95, 409],
  ])("customer group: %s", async (_n, group, unit_price, code) => {
    setup([
      validCart({
        customer: { id: "cus_1", groups: [{ id: group }] },
        items: [
          { id: "item_1", quantity: 1, variant_id: "variant_1", unit_price },
        ],
      }),
    ])
    await withPriceFor(
      (c) =>
        c.customer.groups.some((g: any) => g.id === "cusgroup_vip")
          ? 9.95
          : 12.95,
      async () => {
        expect((await start()).code).toBe(code)
      }
    )
  })

  it.each([
    [true, true, 200],
    [false, false, 200],
    [true, false, 409],
    [false, true, 409],
  ])(
    "line tax inclusive %s, current price tax inclusive %s: %i",
    async (line, current, code) => {
      setup(
        [
          validCart({
            items: [
              {
                id: "item_1",
                quantity: 1,
                variant_id: "variant_1",
                unit_price: 12.95,
                is_tax_inclusive: line,
              },
            ],
          }),
        ],
        [
          variant({
            calculated_price: {
              calculated_amount: 12.95,
              currency_code: "eur",
              is_calculated_price_tax_inclusive: current,
            },
          }),
        ]
      )
      const r = await start()
      expect(r.code).toBe(code)
      expect(r.body.code).toBe(code === 409 ? "price_changed" : undefined)
    }
  )

  it.each([1, 12.95])(
    "a custom-price line (%s) is refused and logged, not repriced",
    async (unit_price) => {
      setup([
        validCart({
          items: [
            {
              id: "item_1",
              quantity: 1,
              variant_id: "variant_1",
              unit_price,
              is_custom_price: true,
            },
          ],
        }),
      ])
      const r = await start()
      expect(r.code).toBe(400)
      expect(r.body.code).toBe("item_unavailable")
      expect(logs()).toContain(`start.custom_price_refused cart_id=${CART}`)
      expect(mockFlows.refreshItems).not.toHaveBeenCalled()
      expectNothingHandedOut()
    }
  )

  describe("Medusa could not delete the payment sessions", () => {
    const refused = new Error("Could not delete all payment sessions")
    beforeEach(() => {
      setup([withSession()], priced(14.95))
      mockFlows.deleteSessions.mockRejectedValue(refused)
    })

    it("paid in the meantime: 409 payment_pending, not repriced", async () => {
      mockStripe.retrieve
        .mockResolvedValueOnce(openCheckoutSession())
        .mockResolvedValue(
          openCheckoutSession({ status: "complete", payment_status: "paid" })
        )
      const r = await start()
      expect(r.code).toBe(409)
      expect(r.body.code).toBe("payment_pending")
      expect(mockStripe.retrieve).toHaveBeenCalledTimes(2)
      expect(mockFlows.refreshItems).not.toHaveBeenCalled()
      expectNothingHandedOut()
    })

    it.each([
      ["still open", () => Promise.resolve(openCheckoutSession())],
      [
        "Stripe unreachable",
        () =>
          Promise.reject(
            Object.assign(new Error("x"), { name: "StripeConnectionError" })
          ),
      ],
    ])("%s: 500 with the original error", async (_n, second) => {
      mockStripe.retrieve
        .mockResolvedValueOnce(openCheckoutSession())
        .mockImplementation(second)
      const r = await start()
      expect(r.code).toBe(500)
      expect(r.body.code).toBe("unexpected")
      expect(logs()).toContain("start.failed reason=Error")
      expect(mockFlows.refreshItems).not.toHaveBeenCalled()
      expectNothingHandedOut()
    })
  })

  it("logs a cart whose price changes again right after repricing", async () => {
    const at = (unit_price: number) =>
      validCart({
        item_total: unit_price,
        items: [
          { id: "item_1", quantity: 1, variant_id: "variant_1", unit_price },
        ],
      })
    // Rule on the total: from 10.00 the price is 8.00, below it 12.95.
    setup([at(12.95), at(8)])
    await withPriceFor(
      (c) => (c.item_total >= 10 ? 8 : 12.95),
      async () => {
        expect((await start()).body.code).toBe("price_changed")
      }
    )
    expect(logs()).toContain(`start.price_unstable cart_id=${CART}`)
  })

  it("does not log an ordinary price change as unstable", async () => {
    const repriced = validCart({
      items: [
        {
          id: "item_1",
          quantity: 1,
          variant_id: "variant_1",
          unit_price: 14.95,
        },
      ],
    })
    setup([validCart(), repriced], priced(14.95))
    expect((await start()).body.code).toBe("price_changed")
    expect(logs()).not.toContain("start.price_unstable")
  })

  it("still answers price_changed when the read after repricing fails", async () => {
    setup([validCart()], priced(14.95))
    const plain = query.graph.getMockImplementation()!
    let cartReads = 0
    query.graph.mockImplementation(async (cfg: any) => {
      if (cfg.entity === "cart" && ++cartReads > 1) throw new Error("db")
      return plain(cfg)
    })
    try {
      expect((await start()).body.code).toBe("price_changed")
      expect(cartReads).toBe(2)
    } finally {
      query.graph.mockImplementation(plain)
    }
  })

  it("only the line whose quantity tier changed is enough to refuse", async () => {
    setup([
      validCart({
        items: [
          { id: "a", quantity: 1, variant_id: "variant_1", unit_price: 12.95 },
          { id: "b", quantity: 2, variant_id: "variant_1", unit_price: 12.95 },
        ],
      }),
    ])
    const plain = query.graph.getMockImplementation()!
    query.graph.mockImplementation(async (cfg: any) =>
      cfg.context?.calculated_price?.quantity === 2
        ? { data: priced(11.95) }
        : plain(cfg)
    )
    try {
      expect((await start()).body.code).toBe("price_changed")
    } finally {
      query.graph.mockImplementation(plain)
    }
  })

  it("no price in the cart's own context: item_unavailable, not repriced", async () => {
    setup()
    const plain = query.graph.getMockImplementation()!
    query.graph.mockImplementation(async (cfg: any) =>
      cfg.context?.calculated_price?.quantity === 1
        ? { data: priced(null) }
        : plain(cfg)
    )
    try {
      const r = await start()
      expect(r.code).toBe(400)
      expect(r.body.code).toBe("item_unavailable")
      expect(mockFlows.refreshItems).not.toHaveBeenCalled()
    } finally {
      query.graph.mockImplementation(plain)
    }
  })
})

describe("start: Stripe and workflow failures", () => {
  const withStoredSession = () =>
    setup([
      validCart({
        payment_collection: {
          id: "paycol_1",
          amount: 12.95,
          payment_sessions: [storedSession()],
        },
      }),
    ])

  it("Stripe unreachable during the in-flight check: 500, nothing replaced", async () => {
    withStoredSession()
    mockStripe.retrieve.mockRejectedValue(
      Object.assign(new Error("connect ECONNREFUSED"), {
        name: "StripeConnectionError",
      })
    )
    const r = await start()
    expect(r.code).toBe(500)
    expect(r.body).toEqual({
      code: "unexpected",
      message: "Checkout could not be started",
    })
    expect(logs()).toContain("start.failed reason=StripeConnectionError")
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  })

  it("Stripe not configured while a Checkout Session exists: 500", async () => {
    withStoredSession()
    mockStripe.configured = false
    const r = await start()
    expect(r.code).toBe(500)
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
  })

  it.each([
    ["paid", { status: "complete", payment_status: "paid" }],
    [
      "processing",
      {
        status: "complete",
        payment_status: "unpaid",
        payment_intent: { status: "processing" },
      },
    ],
  ])(
    "an existing session already %s: 409 payment_pending",
    async (_n, over) => {
      withStoredSession()
      mockStripe.retrieve.mockResolvedValue(openCheckoutSession(over))
      const r = await start()
      expect(r.code).toBe(409)
      expect(r.body.code).toBe("payment_pending")
      expect(mockFlows.createSessions).not.toHaveBeenCalled()
    }
  )

  it("non-Stripe or malformed stored sessions are not looked up", async () => {
    setup([
      validCart({
        payment_collection: {
          id: "paycol_1",
          amount: 12.95,
          payment_sessions: [
            storedSession({ provider_id: "pp_system_default" }),
            storedSession({ data: { checkout_session_id: 42 } }),
            storedSession({ data: null }),
          ],
        },
      }),
    ])
    expect((await start()).code).toBe(200)
    expect(mockStripe.retrieve).not.toHaveBeenCalled()
  })

  it("the delete step's refusal rethrown by message only: 409", async () => {
    mockFlows.createSessions.mockRejectedValue(
      new Error(PAYMENT_PENDING_MESSAGE)
    )
    const r = await start()
    expect(r.code).toBe(409)
    expect(world.orderAccess.setBinding).not.toHaveBeenCalled()
  })

  it.each([
    ["no checkout URL", { result: { id: "payses_new", data: {} } }],
    ["no result", {}],
  ])("a created session with %s: 500, never bound", async (_n, out) => {
    mockFlows.createSessions.mockResolvedValue(out)
    const r = await start()
    expect(r.code).toBe(500)
    expect(world.orderAccess.setBinding).not.toHaveBeenCalled()
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  })

  it("binding fails: 500 and no token (fail closed)", async () => {
    world.orderAccess.setBinding.mockRejectedValue(new Error("db down"))
    const r = await start()
    expect(r.code).toBe(500)
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  })

  it.each([
    // read 0: validated cart (stale collection amount), read 1: after refresh
    ["after the payment collection refresh", true],
    // read 0: validated cart, read 1: the re-check after the session exists
    ["after the session was created", false],
  ])("the cart changed %s: 400, nothing handed out", async (_n, refresh) => {
    const first = refresh
      ? validCart({
          payment_collection: {
            id: "paycol_1",
            amount: 1,
            payment_sessions: [],
          },
        })
      : validCart()
    setup([first, validCart({ email: "other@example.com" })])
    const r = await start()
    expect(r.code).toBe(400)
    expect(r.body.code).toBe("invalid_cart")
    expect(r.body.message).toMatch(/changed/)
    expect(logs()).toContain("start.cart_changed")
    expect(mockFlows.createSessions).toHaveBeenCalledTimes(refresh ? 0 : 1)
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  })

  it("the cart changed before a reuse was handed out: 400", async () => {
    const cart = validCart({
      payment_collection: {
        id: "paycol_1",
        amount: 12.95,
        payment_sessions: [storedSession()],
      },
    })
    setup([cart, validCart({ email: "other@example.com" })])
    world.record = {
      binding_hash: bindingHash(cart),
      bound_session_id: "payses_old",
    }
    const r = await start()
    expect(r.code).toBe(400)
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
  })
})

describe("start: rate limits", () => {
  it("per buyer e-mail: 429 and a log line without the address (B135-03)", async () => {
    process.env.START_EMAIL_RATE_LIMIT = "1"
    try {
      const a = "cart_01ARZ3NDEKTSV4RRFFQ69G5FB1"
      const b = "cart_01ARZ3NDEKTSV4RRFFQ69G5FB2"
      const email = "velocity-buyer@example.com"
      setup([validCart({ id: a, email })])
      expect((await start(a)).code).toBe(200)
      setup([validCart({ id: b, email })])
      const r = await start(b)
      expect(r.code).toBe(429)
      const warned = world.logger.warn.mock.calls.flat().join("\n")
      expect(warned).toContain("start.buyer_velocity")
      expect(warned).not.toContain("example.com")
    } finally {
      process.env.START_EMAIL_RATE_LIMIT = "100000"
    }
  })

  it("market check, then e-mail velocity, then the promotion hold, all under the code's lock (B135-03 x B158-05)", async () => {
    process.env.START_EMAIL_RATE_LIMIT = "1"
    try {
      const email = "merge-order-buyer@example.com"
      const promoCart = (id: string) =>
        validCart({
          id,
          email,
          items: [
            {
              id: "item_1",
              quantity: 1,
              variant_id: "variant_1",
              unit_price: 12.95,
              adjustments: [{ code: "TENOFF", amount: 1 }],
            },
          ],
        })
      const fresh = (id: string) => {
        setup([promoCart(id)])
        cartReads = 0
        lockKeys.length = 0
        pg.raw.mockClear()
        world.promotion.listPromotions.mockResolvedValue([
          { id: "promo_1", code: "TENOFF", limit: 5, used: 0 },
        ])
      }
      const [a, b, c] = ["C1", "C2", "C3"].map(
        (x) => `cart_01ARZ3NDEKTSV4RRFFQ69G5F${x}`
      )

      // Off-market: refused, and it uses none of the buyer's e-mail quota.
      fresh(a)
      jest
        .mocked(assertCartInStoreMarket)
        .mockRejectedValueOnce(
          new CheckoutError("unsupported_country", "Market not supported", 400)
        )
      const off = await start(a)
      expect([off.code, off.body.code]).toEqual([400, "unsupported_country"])
      expect(assertCartInStoreMarket).toHaveBeenLastCalledWith(
        expect.anything(),
        "sc_1",
        "nl"
      )
      expect(pg.raw).not.toHaveBeenCalled()

      // First start of this buyer: counted against live holds under the lock.
      fresh(b)
      expect((await start(b)).code).toBe(200)
      expect(lockKeys).toContainEqual(["ac-promo-hold:TENOFF"])
      expect(pg.raw).toHaveBeenCalledTimes(1)

      // Second start: over the e-mail limit, no hold count, no session.
      fresh(c)
      mockFlows.createSessions.mockClear()
      expect((await start(c)).code).toBe(429)
      expect(lockKeys).toContainEqual(["ac-promo-hold:TENOFF"])
      expect(pg.raw).not.toHaveBeenCalled()
      expect(mockFlows.createSessions).not.toHaveBeenCalled()
    } finally {
      process.env.START_EMAIL_RATE_LIMIT = "100000"
    }
  })

  it("a margin-held cart is refused before the market check and uses no e-mail quota (FINAL-03 x B135-03)", async () => {
    process.env.START_EMAIL_RATE_LIMIT = "1"
    try {
      const email = "margin-hold-buyer@example.com"
      const [a, b, c] = ["D1", "D2", "D3"].map(
        (x) => `cart_01ARZ3NDEKTSV4RRFFQ69G5F${x}`
      )
      const fresh = (id: string) => {
        setup([validCart({ id, email })])
        cartReads = 0
        jest.mocked(assertCartInStoreMarket).mockClear()
        mockFlows.createSessions.mockClear()
      }

      fresh(a)
      jest.mocked(heldVariantIds).mockResolvedValueOnce(new Set(["variant_1"]))
      const held = await start(a)
      expect([held.code, held.body.code]).toEqual([400, "item_unavailable"])
      expect(logs()).toContain("start.margin_hold")
      expect(assertCartInStoreMarket).not.toHaveBeenCalled()
      expect(mockFlows.createSessions).not.toHaveBeenCalled()

      // The hold is gone: this is the buyer's first counted start.
      fresh(b)
      expect((await start(b)).code).toBe(200)
      expect(assertCartInStoreMarket).toHaveBeenCalledTimes(1)

      fresh(c)
      expect((await start(c)).code).toBe(429)
      expect(mockFlows.createSessions).not.toHaveBeenCalled()
    } finally {
      process.env.START_EMAIL_RATE_LIMIT = "100000"
    }
  })

  it("per cart: 429 with Retry-After once the limit is used", async () => {
    process.env.START_RATE_LIMIT = "1"
    try {
      const other = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAW"
      setup([validCart({ id: other })])
      await start(other)
      const r = await start(other)
      expect(r.code).toBe(429)
      expect(r.headers["Retry-After"]).toBe("60")
    } finally {
      process.env.START_RATE_LIMIT = "100000"
    }
  })

  it("per IP: IPv6 addresses of one /64 share the ceiling (R-028)", async () => {
    process.env.START_IP_RATE_LIMIT = "2"
    try {
      expect((await start(CART, "2001:db8:aa:1::1")).code).toBe(200)
      expect((await start(CART, "2001:db8:aa:1::2")).code).toBe(200)
      expect((await start(CART, "2001:db8:aa:1::3")).code).toBe(429)
      expect((await start(CART, "2001:db8:aa:2::1")).code).toBe(200)
    } finally {
      process.env.START_IP_RATE_LIMIT = "100000"
    }
  })

  it("Redis down: start fails open and warns", async () => {
    process.env.REDIS_URL = "redis://127.0.0.1:1"
    try {
      const r = await start()
      expect(r.code).toBe(200)
      expect(logs()).toContain(
        "rate_limit.unavailable limiter=start_ip fail_mode=open"
      )
      expect(logs()).toContain(
        "rate_limit.unavailable limiter=start_cart fail_mode=open"
      )
    } finally {
      delete process.env.REDIS_URL
      await closeRateLimitRedis()
    }
  }, 15_000)
})

/** R-032 (PROMPT-004 AG-004-02): request shapes Medusa may hand the route. */
describe("start: missing request context", () => {
  it("a request without a cart id is refused before any limiter, lock or workflow", async () => {
    setup()
    const q = req(CART)
    delete q.params.cart_id
    const r = res()
    await POST(q, r)
    expect(r.body).toMatchObject({ code: "invalid_cart" })
    expect(mockFlows.createSessions).not.toHaveBeenCalled()
  })

  it("without a publishable key context the sales channel check is skipped, not crashed", async () => {
    setup()
    const q = req(CART)
    delete q.publishable_key_context
    const r = res()
    await POST(q, r)
    expect(r.code).toBe(200)
  })
})

describe("start: promotion usage limit (B126-02)", () => {
  const withPromo = () =>
    validCart({
      items: [
        {
          id: "item_1",
          quantity: 1,
          variant_id: "variant_1",
          unit_price: 12.95,
          adjustments: [{ code: "TENOFF", amount: 1 }],
        },
      ],
    })
  const promotion = (limit: number, used: number) => ({
    listPromotions: jest.fn(async () => [
      { id: "promo_1", code: "TENOFF", limit, used, campaign: null },
    ]),
    listCampaignBudgetUsages: jest.fn(async () => []),
  })

  it("refuses a promotion with no room left before any payment page", async () => {
    setup([withPromo()])
    world.promotion = promotion(1, 1)
    const r = await start()
    expect(r.code).toBe(409)
    expect(r.body.code).toBe("promotion_limit_reached")
    expect(world.orderAccess.rotateToken).not.toHaveBeenCalled()
    const info = world.logger.info.mock.calls.flat().join("\n")
    expect(info).toContain("start.promotion_limit_reached")
  })

  it("lets a promotion with room through", async () => {
    setup([withPromo()])
    world.promotion = promotion(2, 1)
    expect((await start()).code).toBe(200)
  })
})
