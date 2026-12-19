import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  GET,
  unreconciledAfterSeconds,
} from "../store/ac/orders/[order_ref]/status/route"
import { ORDER_ACCESS_MODULE } from "../../modules/order-access"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import { ORDER_OPS_MODULE } from "../../modules/order-ops"
import { POST_PURCHASE_MODULE } from "../../modules/post-purchase"
import { closeRateLimitRedis } from "../../lib/rate-limit/redis"

/**
 * R-032: the order status route's error and fallback branches (Stripe
 * unreachable or unconfigured, malformed sessions, amount mismatches, Redis
 * down) with Query, Stripe and the order-access module replaced by fakes.
 */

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

/** Real limiter unless a test queues a decision (see the flipping-flag test). */
const limitOverride: unknown[] = []
jest.mock("../../lib/rate-limit", () => {
  const actual = jest.requireActual("../../lib/rate-limit")
  return {
    ...actual,
    checkLimit: (...a: unknown[]) =>
      limitOverride.length
        ? Promise.resolve(limitOverride.shift())
        : (actual.checkLimit as (...x: unknown[]) => unknown)(...a),
  }
})

const CART = "cart_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const REF = "AbCdEfGhIjKlMnOpQrStUv"
const PROVIDER = "pp_stripe-checkout_stripe-checkout"
const now = () => Math.floor(Date.now() / 1000)

type World = {
  cartId: string | null
  orderId: string | null
  order: any
  sessions: any[]
  record: any
  marked: boolean
  emitted: unknown[]
  logger: Record<string, jest.Mock>
  extra?: Record<string, unknown>
}
let world: World

const query = {
  graph: jest.fn(async (cfg: any) => {
    switch (cfg.entity) {
      case "order_cart":
        return { data: world.orderId ? [{ order_id: world.orderId }] : [] }
      case "order":
        return { data: world.order ? [world.order] : [] }
      case "cart":
        return {
          data: [
            {
              id: CART,
              sales_channel_id: "sc_store",
              payment_collection: { payment_sessions: world.sessions },
            },
          ],
        }
      default:
        return { data: [] }
    }
  }),
}

const orderAccess = {
  resolveAccess: jest.fn(async () => world.cartId),
  findByCart: jest.fn(async () => world.record),
  markAttention: jest.fn(async () => {
    const first = !world.marked
    world.marked = true
    return first
  }),
}

function req(ip = "198.51.100.20", ref = REF, channels = ["sc_store"]) {
  const registry: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: world.logger,
    [ContainerRegistrationKeys.QUERY]: query,
    [ORDER_ACCESS_MODULE]: orderAccess,
    ...(world.extra ?? {}),
    [Modules.EVENT_BUS]: {
      emit: async (e: unknown) => {
        world.emitted.push(e)
      },
    },
  }
  return {
    params: { order_ref: ref },
    publishable_key_context: { sales_channel_ids: channels },
    headers: {},
    socket: { remoteAddress: ip },
    get: (h: string) => (h === "x-ac-order-token" ? "token" : undefined),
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

async function status(ip?: string, ref?: string, channels?: string[]) {
  const r = res()
  await GET(req(ip, ref, channels), r)
  return r
}

const logs = () =>
  Object.values(world.logger)
    .flatMap((m) => m.mock.calls.flat())
    .join("\n")

function stripeSession(over: Record<string, any> = {}) {
  return {
    id: "payses_1",
    provider_id: PROVIDER,
    data: { checkout_session_id: "cs_test_1", amount_cents: 1295 },
    ...over,
  }
}

function checkoutSession(over: Record<string, any> = {}) {
  return {
    id: "cs_test_1",
    mode: "payment",
    status: "open",
    payment_status: "unpaid",
    currency: "eur",
    amount_total: 1295,
    livemode: false,
    created: now() - 60,
    metadata: { session_id: "payses_1", amount_cents: "1295" },
    payment_intent: null as unknown,
    ...over,
  }
}

const paid = (over: Record<string, any> = {}) =>
  checkoutSession({ status: "complete", payment_status: "paid", ...over })

const saved = { ...process.env }

beforeAll(() => {
  delete process.env.REDIS_URL
  process.env.STATUS_RATE_LIMIT = "100000"
  process.env.STATUS_REF_RATE_LIMIT = "100000"
})

afterAll(async () => {
  process.env = saved
  await closeRateLimitRedis()
})

beforeEach(() => {
  jest.clearAllMocks()
  delete process.env.PAYMENT_UNRECONCILED_MINUTES
  mockStripe.configured = true
  mockStripe.retrieve.mockReset().mockResolvedValue(checkoutSession())
  world = {
    cartId: CART,
    orderId: null,
    order: null,
    sessions: [stripeSession()],
    record: null,
    marked: false,
    emitted: [],
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  }
})

describe("status: with an order", () => {
  const order = (over: Record<string, any> = {}) => ({
    id: "order_1",
    display_id: 7,
    created_at: "2026-11-27T10:00:00Z",
    email: "buyer@example.com",
    currency_code: "eur",
    subtotal: { numeric: 10.7 },
    shipping_total: 0,
    tax_total: "2.25",
    total: { numeric: 12.95 },
    items: [
      {
        title: "Mug",
        variant_title: null,
        quantity: 1,
        unit_price: "12.95",
        total: { numeric: Number.NaN },
      },
    ],
    shipping_address: {
      first_name: "Ada",
      last_name: null,
      city: "Amsterdam",
      country_code: "nl",
    },
    payment_collections: [
      {
        status: "completed",
        payments: [{ provider_id: PROVIDER, captured_at: "2026-11-27" }],
      },
    ],
    ...over,
  })

  it("paid: lists shipments with https tracking and the allowed requests (AG-016-05)", async () => {
    world.orderId = "order_1"
    world.order = order({ id: "order_1", sales_channel_id: "sc_a" })
    world.extra = {
      [SUPPLIER_ORDER_MODULE]: {
        listShipments: async () => [
          {
            carrier_code: "postnl",
            tracking_number: "3S1",
            tracking_url: "https://t.example/3S1",
            status: "in_transit",
          },
          { tracking_url: "http://insecure.example/x", status: "pending" },
        ],
      },
      [ORDER_OPS_MODULE]: { get: async () => ({ status: "in_fulfilment" }) },
    }
    const r = await status()
    expect(r.body.shipments).toEqual([
      expect.objectContaining({
        carrier: "postnl",
        tracking_url: "https://t.example/3S1",
        status: "in_transit",
      }),
      expect.objectContaining({ tracking_url: null, status: "pending" }),
    ])
    expect(r.body.actions).toEqual({
      can_cancel: true,
      can_return: false,
      cancellation_requested: false,
    })
  })

  it("paid: a failing shipment module still answers paid, with no requests offered", async () => {
    world.orderId = "order_1"
    world.order = order({ id: "order_1", sales_channel_id: "sc_a" })
    world.extra = {
      [SUPPLIER_ORDER_MODULE]: {
        listShipments: async () => {
          throw new Error("db down")
        },
      },
      [ORDER_OPS_MODULE]: { get: async () => ({ status: "fulfilled" }) },
    }
    const r = await status()
    expect([r.code, r.body.state, r.body.shipments]).toEqual([200, "paid", []])
    expect(r.body.actions).toEqual({
      can_cancel: false,
      can_return: false,
      cancellation_requested: false,
    })
  })

  it("paid: returns and their refund states come from the post-purchase module", async () => {
    world.orderId = "order_1"
    world.order = order({ id: "order_1", sales_channel_id: "sc_a" })
    const listRefunds = jest.fn(async () => [
      { id: "rf_1", status: "succeeded" },
    ])
    world.extra = {
      [SUPPLIER_ORDER_MODULE]: { listShipments: async () => [] },
      [ORDER_OPS_MODULE]: { get: async () => ({ status: "fulfilled" }) },
      [POST_PURCHASE_MODULE]: {
        listReturns: async () => [
          {
            status: "requested",
            lines: [{ order_line_id: "undefined", quantity: 1 }],
            created_at: "2026-12-01T10:00:00Z",
            refund_request_id: "rf_1",
          },
        ],
        listRefunds,
      },
    }
    const r = await status()
    expect(listRefunds).toHaveBeenCalledWith({
      store_id: "sc_a",
      order_id: "order_1",
      limit: 50,
    })
    expect(r.body.returns).toEqual([
      expect.objectContaining({ refund: "refunded" }),
    ])
  })

  it("paid: returns without a refund request skip the refund lookup; an order without lines has no returnable count", async () => {
    world.orderId = "order_1"
    world.order = order({
      id: "order_1",
      sales_channel_id: "sc_a",
      items: [],
    })
    const listRefunds = jest.fn()
    world.extra = {
      [SUPPLIER_ORDER_MODULE]: { listShipments: async () => [] },
      [ORDER_OPS_MODULE]: { get: async () => ({ status: "fulfilled" }) },
      [POST_PURCHASE_MODULE]: {
        listReturns: async () => [
          {
            status: "requested",
            lines: [],
            created_at: "2026-12-01T10:00:00Z",
          },
        ],
        listRefunds,
      },
    }
    const r = await status()
    expect(listRefunds).not.toHaveBeenCalled()
    expect(r.body.returns).toEqual([
      expect.objectContaining({ refund: "none" }),
    ])
  })

  it("captured: paid with a masked, numeric summary", async () => {
    world.orderId = "order_1"
    world.order = order()
    const r = await status()
    expect(r.code).toBe(200)
    expect(r.body.state).toBe("paid")
    expect(r.body.order).toMatchObject({
      display_id: 7,
      subtotal: 10.7,
      shipping_total: 0,
      tax_total: 2.25,
      total: 12.95,
      email: "b***@example.com",
      shipping_address: { name: "Ada", city: "Amsterdam", country_code: "nl" },
      items: [
        {
          title: "Mug",
          variant_title: null,
          quantity: 1,
          unit_price: 12.95,
          total: null,
        },
      ],
    })
  })

  it("a sparse order still renders (no address, items or totals)", async () => {
    world.orderId = "order_1"
    world.order = order({
      shipping_address: null,
      items: null,
      subtotal: null,
      total: undefined,
      email: null,
    })
    const r = await status()
    expect(r.body.order).toMatchObject({
      items: [],
      subtotal: null,
      total: null,
      email: null,
      shipping_address: { name: "", city: null, country_code: null },
    })
  })

  it.each([
    [
      "the collection is not completed",
      [
        {
          status: "authorized",
          payments: [{ provider_id: PROVIDER, captured_at: "x" }],
        },
      ],
    ],
    [
      "another provider captured",
      [
        {
          status: "completed",
          payments: [{ provider_id: "pp_system_default", captured_at: "x" }],
        },
      ],
    ],
    [
      "nothing captured yet",
      [
        {
          status: "completed",
          payments: [{ provider_id: PROVIDER, captured_at: null }],
        },
      ],
    ],
    ["no payments", [{ status: "completed" }]],
    ["no collections", undefined],
  ])("an order where %s is pending", async (_n, collections) => {
    world.orderId = "order_1"
    world.order = order({ payment_collections: collections })
    expect((await status()).body).toEqual({ state: "pending" })
  })

  it("an order link without an order falls through to the cart", async () => {
    world.orderId = "order_gone"
    world.order = null
    expect((await status()).body).toEqual({ state: "pending" })
  })
})

describe("status: without an order", () => {
  it("binding mismatch: needs_attention at once, Stripe not asked", async () => {
    world.record = { attention_reason: "binding_mismatch" }
    expect((await status()).body).toEqual({ state: "needs_attention" })
    expect(mockStripe.retrieve).not.toHaveBeenCalled()
  })

  it.each([
    [
      "no Stripe session (cart changed)",
      () => (world.sessions = [stripeSession({ provider_id: "pp_other" })]),
      "canceled",
    ],
    [
      "no payment collection",
      () => (world.sessions = undefined as never),
      "canceled",
    ],
    ["Stripe not configured", () => (mockStripe.configured = false), "pending"],
    [
      "a session without Checkout Session id",
      () => (world.sessions = [stripeSession({ data: {} })]),
      "pending",
    ],
    [
      "a session with no data",
      () => (world.sessions = [stripeSession({ data: null })]),
      "pending",
    ],
  ])("%s -> %s", async (_n, arrange, state) => {
    arrange()
    expect((await status()).body).toEqual({ state })
  })

  it.each([
    ["open", checkoutSession(), "pending"],
    ["expired", checkoutSession({ status: "expired" }), "expired"],
    [
      "async payment failed",
      checkoutSession({
        status: "complete",
        payment_intent: { status: "canceled" },
      }),
      "failed",
    ],
    [
      "async payment processing",
      checkoutSession({
        status: "complete",
        payment_intent: { status: "processing" },
      }),
      "pending",
    ],
    ["paid but another amount", paid({ amount_total: 1 }), "failed"],
    ["paid in another currency", paid({ currency: "usd" }), "failed"],
    ["a livemode session", paid({ livemode: true }), "failed"],
    [
      "bound to another payment session",
      paid({ metadata: { session_id: "payses_2", amount_cents: "1295" } }),
      "failed",
    ],
    ["paid just now (webhook in flight)", paid(), "pending"],
  ])("Stripe shows %s -> %s", async (_n, cs, state) => {
    mockStripe.retrieve.mockResolvedValue(cs)
    expect((await status()).body).toEqual({ state })
    expect(orderAccess.markAttention).not.toHaveBeenCalled()
  })

  it.each([
    [
      "with a StripeError code",
      Object.assign(new Error("x"), { code: "api_connection_error" }),
      "code=api_connection_error",
    ],
    ["without a code", new Error("socket hang up"), "code=unknown"],
    ["a thrown non-error", null, "code=unknown"],
  ])("Stripe unreachable %s: pending and logged", async (_n, err, logged) => {
    mockStripe.retrieve.mockRejectedValue(err)
    expect((await status()).body).toEqual({ state: "pending" })
    expect(logs()).toContain(`stripe_unavailable ${logged}`)
  })

  it("paid long ago without an order: needs_attention, flagged and emitted once", async () => {
    mockStripe.retrieve.mockResolvedValue(
      paid({ payment_intent: { id: "pi_1", created: now() - 3600 } })
    )
    expect((await status()).body).toEqual({ state: "needs_attention" })
    expect((await status()).body).toEqual({ state: "needs_attention" })
    expect(orderAccess.markAttention).toHaveBeenCalledWith(CART, "unreconciled")
    expect(world.emitted).toEqual([
      {
        name: "ac.payment.unreconciled",
        data: { cart_id: CART, payment_session_id: "payses_1" },
      },
    ])
    expect(logs()).toContain("payment.unreconciled")
  })

  it("the paid time falls back to the Checkout Session; none known stays pending", async () => {
    process.env.PAYMENT_UNRECONCILED_MINUTES = "0"
    mockStripe.retrieve.mockResolvedValue(paid({ payment_intent: "pi_1" }))
    expect((await status()).body).toEqual({ state: "needs_attention" })
    world.marked = false
    mockStripe.retrieve.mockResolvedValue(
      paid({ payment_intent: { id: "pi_1" }, created: undefined })
    )
    expect((await status()).body).toEqual({ state: "pending" })
  })

  it("PAYMENT_UNRECONCILED_MINUTES: default 10, never negative", () => {
    for (const [raw, secs] of [
      [undefined, 600],
      ["", 600],
      ["abc", 600],
      ["2", 120],
      ["-5", 0],
      ["0", 0],
    ] as const) {
      if (raw === undefined) delete process.env.PAYMENT_UNRECONCILED_MINUTES
      else process.env.PAYMENT_UNRECONCILED_MINUTES = raw
      expect(unreconciledAfterSeconds()).toBe(secs)
    }
  })
})

describe("status: failed lookups", () => {
  it("unknown ref or wrong token: the same 404", async () => {
    world.cartId = null
    const r = await status()
    expect(r.code).toBe(404)
    expect(r.body).toEqual({ code: "not_found", message: "Order not found" })
    expect(query.graph).not.toHaveBeenCalledWith(
      expect.objectContaining({ entity: "order" })
    )
  })

  it("a valid token under another store's key: the same 404, no order read (B184-01)", async () => {
    for (const channels of [["sc_other"], [], null as any]) {
      query.graph.mockClear()
      const r = await status("198.51.100.21", REF, channels)
      expect([r.code, r.body]).toEqual([
        404,
        { code: "not_found", message: "Order not found" },
      ])
      expect(query.graph).not.toHaveBeenCalledWith(
        expect.objectContaining({ entity: "order" })
      )
    }
  })

  it("per order_ref: 429 once the ref's failures are used up, from any IP", async () => {
    world.cartId = null
    process.env.STATUS_REF_RATE_LIMIT = "2"
    try {
      const ref = "ZZZZZZZZZZZZZZZZZZZZZ1"
      expect((await status("192.0.2.1", ref)).code).toBe(404)
      expect((await status("192.0.2.2", ref)).code).toBe(404)
      const r = await status("192.0.2.3", ref)
      expect(r.code).toBe(429)
      expect(r.headers["Retry-After"]).toBe("60")
    } finally {
      process.env.STATUS_REF_RATE_LIMIT = "100000"
    }
  })

  it("429 uses the refusing decision's Retry-After even if a decision's flag reads differently", async () => {
    world.cartId = null
    let reads = 0
    limitOverride.push(
      {
        get allowed() {
          return reads++ === 0 ? false : true
        },
        retryAfterSeconds: 9,
      },
      { allowed: false, retryAfterSeconds: 3 }
    )
    const r = await status("192.0.2.77")
    expect(r.code).toBe(429)
    expect(r.headers["Retry-After"]).toBe("3")
  })

  it("per IP: IPv6 addresses of one /64 share the budget (R-028)", async () => {
    world.cartId = null
    process.env.STATUS_RATE_LIMIT = "2"
    try {
      expect((await status("2001:db8:bb:1::1", "r1")).code).toBe(404)
      expect((await status("2001:db8:bb:1::2", "r2")).code).toBe(404)
      expect((await status("2001:db8:bb:1::3", "r3")).code).toBe(429)
      expect((await status("2001:db8:bb:2::1", "r4")).code).toBe(404)
    } finally {
      process.env.STATUS_RATE_LIMIT = "100000"
    }
  })

  it("Redis down: failed lookups fail closed, valid tokens still work", async () => {
    process.env.REDIS_URL = "redis://127.0.0.1:1"
    try {
      world.cartId = null
      const r = await status()
      expect(r.code).toBe(429)
      expect(r.headers["Retry-After"]).toBe("60")
      expect(logs()).toContain(
        "rate_limit.unavailable limiter=status_fail_ip fail_mode=closed"
      )
      world.cartId = CART
      expect((await status()).code).toBe(200)
    } finally {
      delete process.env.REDIS_URL
      await closeRateLimitRedis()
    }
  }, 15_000)
})

/** R-032 (PROMPT-004 AG-004-02). */
describe("status: missing order_ref", () => {
  it("a request without an order_ref gets the same 404 and counts against the per-IP failure budget", async () => {
    world.cartId = null
    process.env.STATUS_RATE_LIMIT = "2"
    const missingRef = async () => {
      const q = req("192.0.2.77")
      delete q.params.order_ref
      const r = res()
      await GET(q, r)
      return r
    }
    try {
      const first = await missingRef()
      expect(first.code).toBe(404)
      expect(first.body).toEqual({
        code: "not_found",
        message: "Order not found",
      })
      expect((await missingRef()).code).toBe(404)
      const third = await missingRef()
      expect(third.code).toBe(429)
      expect(third.headers["Retry-After"]).toBe("60")
    } finally {
      process.env.STATUS_RATE_LIMIT = "100000"
    }
  })
})
