import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { LiveStripeKeyError } from "../../../../modules/stripe-checkout/guard"
import {
  containerEntryStore,
  containerOrderSource,
  failureCode,
  ORDER_FIELDS,
  ORDER_PAGE,
  runStripeSync,
  STRIPE_SYNC_ACTOR,
  stripeFromEnv,
} from "../medusa"
import { NOW } from "./fakes"

/** Wiring to Medusa; no database, no network. */

function container(over: { graph?: jest.Mock; analytics?: any } = {}) {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const graph = over.graph ?? jest.fn(async () => ({ data: [] }))
  const analytics = over.analytics ?? {
    refundsCheckedUntil: jest.fn(async () => "2026-12-01"),
    entriesAsOf: jest.fn(async () => []),
    addEntry: jest.fn(async () => ({})),
  }
  const c = {
    resolve: (key: string) =>
      key === ContainerRegistrationKeys.LOGGER
        ? logger
        : key === ContainerRegistrationKeys.QUERY
          ? { graph }
          : key === "commerce_analytics"
            ? analytics
            : (() => {
                throw new Error(`unexpected ${key}`)
              })(),
  }
  return { c: c as any, logger, graph, analytics }
}

describe("stripeFromEnv", () => {
  it("is null without a key and a read port with a test key", () => {
    expect(stripeFromEnv({})).toBeNull()
    const port = stripeFromEnv({ STRIPE_TEST_SECRET_KEY: "sk_test_abc" })
    expect(Object.keys(port!).sort()).toEqual([
      "listRefunds",
      "listRefundsSince",
      "retrieveCheckoutSession",
      "retrievePaymentIntent",
    ])
  })

  it("refuses a live key anywhere in the environment", () => {
    expect(() =>
      stripeFromEnv({ STRIPE_TEST_SECRET_KEY: "sk_live_x" })
    ).toThrow(LiveStripeKeyError)
    expect(() => stripeFromEnv({ OTHER: "rk_live_x" })).toThrow(
      LiveStripeKeyError
    )
  })
})

describe("containerOrderSource", () => {
  it("lists sales channels as stores", async () => {
    const graph = jest.fn(async () => ({
      data: [{ id: "sc_1" }, { id: "sc_2" }],
    }))
    const { c } = container({ graph })
    expect(await containerOrderSource(c).storeIds()).toEqual(["sc_1", "sc_2"])
    expect(graph).toHaveBeenCalledWith({
      entity: "sales_channel",
      fields: ["id"],
    })
  })

  it("pages through a store's orders and reads no customer field", async () => {
    const full = Array.from({ length: ORDER_PAGE }, (_, i) => ({ id: `o${i}` }))
    const graph = jest
      .fn()
      .mockResolvedValueOnce({ data: full })
      .mockResolvedValueOnce({ data: [{ id: "last" }] })
      .mockResolvedValueOnce({ data: [] })
    const { c } = container({ graph })
    const src = containerOrderSource(c)
    const from = new Date("2026-06-01T00:00:00Z")
    expect(await src.orders("sc_1", from)).toHaveLength(ORDER_PAGE + 1)
    expect(graph.mock.calls[1][0]).toEqual({
      entity: "order",
      fields: ORDER_FIELDS,
      filters: { sales_channel_id: "sc_1", created_at: { $gte: from } },
      pagination: {
        skip: ORDER_PAGE,
        take: ORDER_PAGE,
        order: { created_at: "ASC" },
      },
    })
    expect(await src.orders("sc_1", null)).toEqual([])
    expect(graph.mock.calls[2][0].filters).toEqual({ sales_channel_id: "sc_1" })
    for (const f of ORDER_FIELDS)
      expect(f).not.toMatch(/email|address|customer|name|phone/)
  })
})

describe("containerOrderSource.orderForPaymentSession", () => {
  it("follows payment session, payment collection link and order", async () => {
    const graph = jest
      .fn()
      .mockResolvedValueOnce({ data: [{ payment_collection_id: "pay_col_1" }] })
      .mockResolvedValueOnce({ data: [{ order_id: "order_1" }] })
      .mockResolvedValueOnce({ data: [{ id: "order_1" }] })
    const { c } = container({ graph })
    expect(
      await containerOrderSource(c).orderForPaymentSession("payses_1")
    ).toEqual({ id: "order_1" })
    expect(graph.mock.calls.map((x) => x[0])).toEqual([
      {
        entity: "payment_session",
        fields: ["payment_collection_id"],
        filters: { id: "payses_1" },
      },
      {
        entity: "order_payment_collection",
        fields: ["order_id"],
        filters: { payment_collection_id: "pay_col_1" },
      },
      { entity: "order", fields: ORDER_FIELDS, filters: { id: "order_1" } },
    ])
  })

  it.each([
    [[{ data: [] }]],
    [[{ data: [{ payment_collection_id: "p" }] }, { data: [] }]],
    [
      [
        { data: [{ payment_collection_id: "p" }] },
        { data: [{ order_id: "o" }] },
        { data: [] },
      ],
    ],
  ])("is null when a step finds nothing (%#)", async (answers) => {
    const graph = jest.fn()
    for (const a of answers) graph.mockResolvedValueOnce(a)
    const { c } = container({ graph })
    expect(
      await containerOrderSource(c).orderForPaymentSession("payses_1")
    ).toBeNull()
  })
})

describe("containerEntryStore", () => {
  it("reads and appends through commerce_analytics with the sync's source and actor", async () => {
    const { c, analytics } = container()
    const store = containerEntryStore(c)
    expect(await store.refundsCheckedUntil("sc_1")).toBe("2026-12-01")
    await store.newestForLine("refund_minor", "ordli_1", NOW)
    expect(analytics.entriesAsOf).toHaveBeenCalledWith({
      kind: "refund_minor",
      order_line_id: "ordli_1",
      at: NOW,
    })
    await store.addEntry({
      kind: "refunds_checked_until",
      store_id: "sc_1",
      value: "2026-12-10",
    })
    expect(analytics.addEntry).toHaveBeenCalledWith({
      kind: "refunds_checked_until",
      store_id: "sc_1",
      value: "2026-12-10",
      source_note_code: "stripe_dashboard",
      entered_by: STRIPE_SYNC_ACTOR,
    })
  })
})

describe("runStripeSync", () => {
  it("logs missing_key and writes nothing without a key", async () => {
    const { c, logger, graph, analytics } = container()
    expect(await runStripeSync(c, NOW, {})).toEqual({ status: "no_key" })
    expect(graph).not.toHaveBeenCalled()
    expect(analytics.addEntry).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(
      "[measurement-stripe] sync.skipped code=missing_key"
    )
  })

  it("runs over every store with a test key", async () => {
    const graph = jest.fn(async () => ({ data: [] }))
    const { c, logger } = container({ graph })
    const r = await runStripeSync(c, NOW, {
      STRIPE_TEST_SECRET_KEY: "sk_test_abc",
    })
    expect(r).toEqual({
      status: "done",
      counts: {
        stores: 0,
        orders: 0,
        written: 0,
        skipped: 0,
        stores_failed: 0,
      },
    })
    expect(logger.info).toHaveBeenCalledWith(
      "[measurement-stripe] sync.done stores=0 orders=0 written=0 skipped=0 stores_failed=0"
    )
  })

  it("never throws: a live key or a failed store list is a logged code", async () => {
    const { c, logger, analytics } = container()
    expect(
      await runStripeSync(c, NOW, { STRIPE_SECRET_KEY: "sk_live_x" })
    ).toEqual({
      status: "failed",
      code: "live_key",
    })
    const broken = container({
      graph: jest.fn(async () => {
        throw new Error("db down sc_1")
      }),
    })
    expect(
      await runStripeSync(broken.c, NOW, {
        STRIPE_TEST_SECRET_KEY: "sk_test_abc",
      })
    ).toEqual({ status: "failed", code: "unknown" })
    expect(logger.error).toHaveBeenCalledWith(
      "[measurement-stripe] sync.failed code=live_key"
    )
    expect(broken.logger.error).toHaveBeenCalledWith(
      "[measurement-stripe] sync.failed code=unknown"
    )
    expect(analytics.addEntry).not.toHaveBeenCalled()
  })

  it("defaults to the current time and process.env", async () => {
    const { c } = container()
    const saved = process.env.STRIPE_TEST_SECRET_KEY
    delete process.env.STRIPE_TEST_SECRET_KEY
    try {
      expect(await runStripeSync(c)).toEqual({ status: "no_key" })
    } finally {
      if (saved !== undefined) process.env.STRIPE_TEST_SECRET_KEY = saved
    }
  })

  it("maps only a live key error to live_key", () => {
    expect(failureCode(new LiveStripeKeyError("X"))).toBe("live_key")
    expect(failureCode("x")).toBe("unknown")
  })
})
