import {
  ORDER_PAYMENT_FACTS_KEY,
  REFUND_EXECUTOR_KEY,
  RISK_FACTS_KEY,
  medusaOrderPayments,
  medusaRiskFacts,
  resolveOrderPayments,
  resolveRefundExecutor,
  resolveRiskFacts,
  toOrderPaymentFacts,
  CARD_FINGERPRINT_KEY,
  cardFingerprintHash,
} from "../sources"
import { riskRulesFromEnv } from "../flows"

const STRIPE = "pp_stripe-checkout_stripe-checkout"

const order = (over: Record<string, unknown> = {}) => ({
  id: "order_1",
  currency_code: "EUR",
  sales_channel_id: "sc_a",
  status: "pending",
  canceled_at: null,
  shipping_address: { country_code: "nl" },
  items: [{ id: "line_1", quantity: 2 }],
  fulfillments: [
    { delivered_at: "2026-12-01T10:00:00Z" },
    { delivered_at: null },
    { delivered_at: "2026-12-03T10:00:00Z" },
  ],
  payment_collections: [
    {
      payments: [
        {
          id: "pay_1",
          provider_id: STRIPE,
          captured_at: "2026-11-30T00:00:00Z",
          canceled_at: null,
          data: { payment_intent_id: "pi_abc" },
          captures: [{ amount: 30 }, { amount: { numeric: 20.5 } }],
          refunds: [{ amount: "5.25" }],
        },
        {
          id: "pay_x",
          provider_id: STRIPE,
          captured_at: null,
          captures: [{ amount: 9 }],
        },
        {
          id: "pay_c",
          provider_id: STRIPE,
          captured_at: "x",
          canceled_at: "y",
          captures: [{ amount: 9 }],
        },
        {
          id: "pay_o",
          provider_id: "pp_other",
          captured_at: "x",
          captures: [{ amount: 9 }],
        },
      ],
    },
  ],
  ...over,
})

describe("toOrderPaymentFacts", () => {
  it("keeps captured, uncancelled payments of the accepted providers, in cents", () => {
    expect(toOrderPaymentFacts(order(), [STRIPE])).toEqual({
      order_id: "order_1",
      store_id: "sc_a",
      currency: "eur",
      status: "pending",
      canceled_at: null,
      market: "nl",
      delivered_at: "2026-12-03T10:00:00.000Z",
      lines: [{ order_line_id: "line_1", quantity: 2, total_minor: null }],
      shipping_total_minor: null,
      payments: [
        {
          payment_id: "pay_1",
          provider_id: STRIPE,
          provider_payment_ref: "pi_abc",
          currency: "eur",
          captured_minor: 5_050,
          provider_refunded_minor: 525,
        },
      ],
    })
  })

  it("handles missing data: no PaymentIntent, no address, no deliveries", () => {
    const f = toOrderPaymentFacts(
      order({
        shipping_address: null,
        fulfillments: undefined,
        sales_channel_id: undefined,
        status: 5,
        canceled_at: "not a date",
        items: undefined,
        payment_collections: [
          {
            payments: [
              {
                id: "p",
                provider_id: STRIPE,
                captured_at: "x",
                data: { payment_intent_id: "bad id" },
              },
            ],
          },
          {},
        ],
      }),
      [STRIPE]
    )
    expect(f).toMatchObject({
      store_id: null,
      status: null,
      canceled_at: null,
      market: null,
      delivered_at: null,
      lines: [],
      payments: [
        {
          payment_id: "p",
          provider_payment_ref: null,
          captured_minor: 0,
          provider_refunded_minor: 0,
        },
      ],
    })
  })

  it("refuses unreadable amounts", () => {
    expect(() =>
      toOrderPaymentFacts(
        order({
          payment_collections: [
            {
              payments: [
                {
                  id: "p",
                  provider_id: STRIPE,
                  captured_at: "x",
                  captures: [{ amount: "abc" }],
                },
              ],
            },
          ],
        }),
        [STRIPE]
      )
    ).toThrow(
      expect.objectContaining({ code: "payment_unreadable", status: 409 })
    )
  })
})

function fakeQuery(handler: (q: any) => any[]) {
  const calls: any[] = []
  return {
    calls,
    container: {
      resolve: (k: string) => {
        if (k === "query")
          return {
            graph: async (q: any) => {
              calls.push(q)
              return { data: handler(q) }
            },
          }
        throw new Error(`unknown ${k}`)
      },
    },
  }
}

describe("medusa readers", () => {
  it("order payments: reads the order through Query, null when missing", async () => {
    const q = fakeQuery((x) => (x.filters.id === "order_1" ? [order()] : []))
    const src = medusaOrderPayments(q.container)
    expect((await src.read("order_1"))?.payments).toHaveLength(1)
    expect(await src.read("order_2")).toBeNull()
    expect(q.calls[0].entity).toBe("order")
  })

  it("risk facts: velocity by e-mail inside the window, error sessions, never returns the e-mail", async () => {
    const created = "2026-12-11T12:00:00.000Z"
    const q = fakeQuery((x) =>
      x.filters.id
        ? [
            {
              id: "order_1",
              email: "buyer@example.test",
              created_at: created,
              currency_code: "eur",
              sales_channel_id: "sc_a",
              total: 120.5,
              billing_address: { country_code: "be" },
              shipping_address: { country_code: "nl" },
              payment_collections: [
                {
                  payment_sessions: [
                    { status: "error" },
                    { status: "canceled" },
                    { status: "error" },
                  ],
                },
              ],
            },
          ]
        : [
            { id: "o_a", created_at: "2026-12-11T01:00:00.000Z" },
            { id: "order_1", created_at: created },
            { id: "o_later", created_at: "2026-12-11T13:00:00.000Z" },
          ]
    )
    const r = await medusaRiskFacts(q.container).read("order_1")
    expect(r).toEqual({
      store_id: "sc_a",
      facts: {
        order_id: "order_1",
        order_total_minor: 12_050,
        currency: "eur",
        billing_country: "be",
        shipping_country: "nl",
        orders_in_window: 2,
        failed_payment_attempts: 2,
        // B135-03: o_a is only 11 h older, so it is not yet customer
        // history (IR-W2-140 M1); no Stripe payment -> card rule not
        // evaluated (fields omitted).
        previous_orders: 0,
      },
    })
    expect(JSON.stringify(r)).not.toContain("example.test")
    expect(q.calls[1].filters.email).toBe("buyer@example.test")
    expect(q.calls[1].filters.created_at.$gte).toEqual(
      new Date("2026-12-10T12:00:00.000Z")
    )
  })

  it("risk facts (B135-03): card fingerprint is hashed at once and counted per store", async () => {
    const created = "2026-12-11T12:00:00.000Z"
    const counted: any[] = []
    const container = {
      resolve: (k: string) => {
        if (k === "query")
          return {
            graph: async (q: any) => ({
              data: q.filters.id
                ? [
                    {
                      id: "order_1",
                      email: "buyer@example.test",
                      created_at: created,
                      currency_code: "eur",
                      sales_channel_id: "sc_a",
                      total: 200,
                      payment_collections: [
                        {
                          payment_sessions: [],
                          payments: [
                            {
                              provider_id: "pp_stripe-checkout_stripe-checkout",
                              captured_at: created,
                              data: { payment_intent_id: "pi_test_1" },
                            },
                          ],
                        },
                      ],
                    },
                  ]
                : [{ id: "order_1", created_at: created }],
            }),
          }
        if (k === CARD_FINGERPRINT_KEY)
          return {
            fingerprint: async (pi: string) =>
              pi === "pi_test_1" ? "fpRAW42" : null,
          }
        if (k === "post_purchase")
          return {
            countRecentCardOrders: async (i: any) => {
              counted.push(i)
              return 4
            },
          }
        throw new Error(`unknown ${k}`)
      },
    }
    const r = await medusaRiskFacts(container).read("order_1")
    const h = cardFingerprintHash("fpRAW42")
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(r?.facts).toMatchObject({
      previous_orders: 0,
      card_fingerprint_hash: h,
      card_orders_in_window: 5,
    })
    expect(JSON.stringify(r)).not.toContain("fpRAW42")
    expect(counted[0]).toMatchObject({
      store_id: "sc_a",
      card_fingerprint_hash: h,
      exclude_order_id: "order_1",
    })
  })

  it("risk facts (IR-W2-140 M1/L2): only established orders are history; several card payments = unknown", async () => {
    const created = "2026-12-11T12:00:00.000Z"
    const pay = (pi: string) => ({
      provider_id: "pp_stripe-checkout_stripe-checkout",
      captured_at: created,
      data: { payment_intent_id: pi },
    })
    const calls: any[] = []
    const container = {
      resolve: (k: string) => {
        if (k === "query")
          return {
            graph: async (q: any) => {
              calls.push(q)
              return {
                data: q.filters.id
                  ? [
                      {
                        id: "order_1",
                        email: "buyer@example.test",
                        created_at: created,
                        currency_code: "eur",
                        sales_channel_id: "sc_a",
                        total: 900,
                        payment_collections: [
                          {
                            payment_sessions: [],
                            payments: [pay("pi_test_1"), pay("pi_test_2")],
                          },
                        ],
                      },
                    ]
                  : [
                      // established: 3 days older, not cancelled -> counts
                      {
                        id: "o_old",
                        created_at: "2026-12-08T12:00:00.000Z",
                        status: "completed",
                      },
                      // cancelled -> never history
                      {
                        id: "o_cancelled",
                        created_at: "2026-12-08T12:00:00.000Z",
                        status: "canceled",
                      },
                      // a cheap order placed minutes before -> not history
                      {
                        id: "o_recent",
                        created_at: "2026-12-11T11:55:00.000Z",
                        status: "pending",
                      },
                      { id: "order_1", created_at: created, status: "pending" },
                    ],
              }
            },
          }
        if (k === CARD_FINGERPRINT_KEY)
          return {
            fingerprint: async () => {
              throw new Error("must not be read for an ambiguous card")
            },
          }
        throw new Error(`unknown ${k}`)
      },
    }
    const r = await medusaRiskFacts(container).read("order_1")
    expect(r?.facts).toMatchObject({
      previous_orders: 1,
      card_fingerprint_hash: null,
      card_orders_in_window: null,
    })
    const history = calls[calls.length - 1]
    expect(history.filters.created_at.$lte).toEqual(
      new Date("2026-12-10T12:00:00.000Z")
    )
  })

  it("risk facts: unknown velocity without e-mail, null for a missing order or unreadable total", async () => {
    const base = { id: "order_1", currency_code: "eur", total: 10 }
    expect(
      (await medusaRiskFacts(fakeQuery(() => [base]).container).read("order_1"))
        ?.facts
    ).toMatchObject({
      orders_in_window: null,
      failed_payment_attempts: 0,
      billing_country: null,
    })
    expect(
      await medusaRiskFacts(fakeQuery(() => []).container).read("x")
    ).toBeNull()
    expect(
      await medusaRiskFacts(
        fakeQuery(() => [{ ...base, total: "abc" }]).container
      ).read("order_1")
    ).toBeNull()
  })
})

describe("port resolution", () => {
  const container = (bound: Record<string, unknown>) => ({
    resolve: (k: string) => {
      if (k in bound) return bound[k]
      throw new Error("not registered")
    },
  })

  it("uses a bound port, else the default", async () => {
    const facts = { read: async () => null }
    const risk = { read: async () => null }
    const exec = { create: async () => ({}), lookup: async () => ({}) }
    const c = container({
      [ORDER_PAYMENT_FACTS_KEY]: facts,
      [RISK_FACTS_KEY]: risk,
      [REFUND_EXECUTOR_KEY]: exec,
    })
    expect(resolveOrderPayments(c)).toBe(facts)
    expect(resolveRiskFacts(c)).toBe(risk)
    expect(resolveRefundExecutor(c)).toBe(exec)
    const empty = container({ [REFUND_EXECUTOR_KEY]: { create: 1 } })
    expect(typeof resolveOrderPayments(empty).read).toBe("function")
    expect(typeof resolveRiskFacts(empty).read).toBe("function")
    const def = resolveRefundExecutor(empty)
    expect(typeof def.create).toBe("function")
    expect(typeof def.lookup).toBe("function")
  })

  it("uses a bound executor only under NODE_ENV=test, never at runtime", async () => {
    const exec = { create: jest.fn(), lookup: jest.fn() }
    const c = container({ [REFUND_EXECUTOR_KEY]: exec })
    expect(resolveRefundExecutor(c, { NODE_ENV: "test" })).toBe(exec)
    const prod = resolveRefundExecutor(c, {
      NODE_ENV: "production",
      STRIPE_TEST_SECRET_KEY: "sk_live_x",
    })
    expect(prod).not.toBe(exec)
    // The environment executor still refuses a key that is not sk_test_.
    await expect(
      prod.lookup({
        payment_intent_id: "pi_1",
        idempotency_key: "ac-refund:x:a1",
      })
    ).rejects.toMatchObject({ code: "stripe_key_not_test" })
  })
})

describe("riskRulesFromEnv", () => {
  it("defaults, parses, and refuses invalid rules loudly", () => {
    expect(riskRulesFromEnv({}).review_score).toBe(50)
    expect(
      riskRulesFromEnv({ POST_PURCHASE_RISK_RULES: " " }).review_score
    ).toBe(50)
    const rules = {
      high_value_minor: { eur: 1 },
      velocity_max_orders: 2,
      failed_payments_max: 2,
      review_score: 40,
    }
    expect(
      riskRulesFromEnv({ POST_PURCHASE_RISK_RULES: JSON.stringify(rules) })
    ).toEqual(rules)
    for (const bad of ["{", JSON.stringify({ ...rules, review_score: 0 })])
      expect(() => riskRulesFromEnv({ POST_PURCHASE_RISK_RULES: bad })).toThrow(
        expect.objectContaining({ code: "risk_rules_invalid" })
      )
  })
})

describe("toOrderPaymentFacts line and shipping totals (B119-08)", () => {
  it("reads paid line totals and shipping in cents; missing or negative is null", () => {
    const f = toOrderPaymentFacts(
      {
        id: "order_t",
        currency_code: "eur",
        sales_channel_id: "sc_a",
        items: [
          { id: "l1", quantity: 2, total: 24.2 },
          { id: "l2", quantity: 1, total: { numeric: 9.99 } },
          { id: "l3", quantity: 1, total: -1 },
          { id: "l4", quantity: 1 },
        ],
        shipping_total: 4.95,
        payment_collections: [],
      },
      ["pp_x"]
    )
    expect(f.lines.map((l) => l.total_minor)).toEqual([2420, 999, null, null])
    expect(f.shipping_total_minor).toBe(495)
  })
})
