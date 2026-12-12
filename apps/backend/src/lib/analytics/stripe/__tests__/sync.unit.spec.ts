import { orderLineContribution } from "../../rules"
import type { OrderLineInput } from "../../types"
import { SKIP_CODES } from "../map"
import {
  CAPTURE_LAG_DAYS,
  REFUND_SCAN_OVERLAP_DAYS,
  syncStripeMeasurement,
} from "../sync"
import type { RawOrder } from "../ports"
import {
  NOW,
  STORE,
  fakeEntries,
  fakeLogger,
  fakeOrders,
  fakeStripe,
  fakeStripeClient as fakeStripeRaw,
  intent,
  order,
  piOf,
  refund,
  sessionOf,
} from "./fakes"

/** AG-008-04 acceptance criteria against in-memory fakes. */

const THREE = [
  { id: "ordli_a", total: "1000" },
  { id: "ordli_b", total: "2000" },
  { id: "ordli_c", total: "3000" },
]

function setup(
  orders: RawOrder[],
  stripeData: Parameters<typeof fakeStripe>[0],
  seed: Parameters<typeof fakeEntries>[0] = []
) {
  const stripe = fakeStripe(stripeData)
  const entries = fakeEntries(seed)
  const source = fakeOrders(orders)
  const logger = fakeLogger()
  const run = (now = NOW) =>
    syncStripeMeasurement(
      { stripe: stripe.port, orders: source, entries: entries.store, logger },
      now
    )
  return { stripe, entries, source, logger, run }
}

const fees = (w: any[]) =>
  w.filter((e) => e.kind === "payment_fee_minor").map((e) => e.value)
const checked = (w: any[]) =>
  w.filter((e) => e.kind === "refunds_checked_until").map((e) => e.value)
const refunds = (w: any[]) => w.filter((e) => e.kind === "refund_minor")

/** Every log line: a fixed scope, an event, and only codes or counts. */
const LOG_LINE =
  /^\[measurement-stripe\] [a-z_.]+( (code=[a-z_]+|[a-z_]+=\d+))*$/

describe("syncStripeMeasurement", () => {
  it("AC1: a fee of 7 cents on 3 lines writes entries that add up to 7", async () => {
    const t = setup([order("order_1", THREE)], {
      intents: { pi_order1: intent(7) },
    })
    const r = await t.run()
    expect(fees(t.entries.written)).toEqual(["1", "2", "4"])
    expect(fees(t.entries.written).reduce((a, b) => a + Number(b), 0)).toBe(7)
    // Every line has a fee entry, with the Stripe source and the line key.
    expect(t.entries.written.slice(0, 3)).toEqual(
      THREE.map((l, i) => ({
        kind: "payment_fee_minor",
        store_id: STORE,
        order_id: "order_1",
        order_line_id: l.id,
        value: ["1", "2", "4"][i],
      }))
    )
    // No refund: nothing written for refunds, the date moves to yesterday.
    expect(refunds(t.entries.written)).toEqual([])
    expect(checked(t.entries.written)).toEqual(["2026-12-10"])
    expect(r).toEqual({
      status: "done",
      counts: {
        stores: 1,
        orders: 1,
        written: 4,
        skipped: 0,
        stores_failed: 0,
      },
    })
  })

  it("AC2: a refund on a single-line order lowers its contribution by the refund without VAT", async () => {
    const t = setup([order("order_1", [{ id: "ordli_a", total: "2499" }])], {
      intents: { pi_order1: intent(62) },
      refunds: { pi_order1: [refund(1210), refund(500, { status: "failed" })] },
    })
    await t.run()
    const [entry] = refunds(t.entries.written)
    // 1210 incl. 21 % VAT is 1000 without VAT; the failed refund is ignored.
    expect(entry).toMatchObject({ order_line_id: "ordli_a", value: "1000" })
    expect(checked(t.entries.written)).toEqual(["2026-12-10"])

    const line: OrderLineInput = {
      order_id: "order_1",
      line_id: "ordli_a",
      product_id: "prod_1",
      variant_id: "variant_1",
      store_id: STORE,
      market: "nl",
      captured_at: "2026-12-01T12:00:00.000Z",
      quantity: 1,
      total: "2499",
      currency: "eur",
      vat_bp: "2100",
    }
    const costs = {
      unit_cost: "800",
      unit_cost_reason: null,
      unit_cost_label: "actual",
      unit_shipping: "395",
      unit_shipping_label: "actual",
      fee_bp: "0",
      fee_fixed: "62",
      fee_label: "actual",
    } as const
    const c = (amount: string) =>
      Number(
        orderLineContribution(
          line,
          costs,
          "62",
          { status: "checked", amount_excl_vat: amount },
          { settled: true }
        ).contribution
      )
    expect(c("0") - c(entry.value)).toBe(1000)
  })

  it("AC2: a refund on a multi-line order writes no refund and holds the date before that day", async () => {
    const t = setup(
      [
        order("order_1", THREE, { captured_at: "2026-12-05T08:00:00.000Z" }),
        order("order_2", [{ id: "ordli_d", total: "500" }], {
          captured_at: "2026-12-07T08:00:00.000Z",
        }),
      ],
      {
        intents: { pi_order1: intent(7), pi_order2: intent(3) },
        refunds: { pi_order1: [refund(1000)] },
      }
    )
    const r = await t.run()
    expect(refunds(t.entries.written)).toEqual([])
    // Fees are still written for every line.
    expect(fees(t.entries.written)).toEqual(["1", "2", "4", "3"])
    expect(checked(t.entries.written)).toEqual(["2026-12-04"])
    expect(t.logger.lines).toContain(
      "[measurement-stripe] measurement.stripe_blocked refund_needs_split=1"
    )
    expect(r).toMatchObject({ counts: { skipped: 1 } })
  })

  it("AC3: a rerun with unchanged Stripe data writes 0 rows; a changed fee writes one correction per line", async () => {
    const data = {
      intents: { pi_order1: intent(7) },
      refunds: { pi_order1: [] },
    }
    // Captured today: still a new order on the next runs, so its fee is read.
    const t = setup(
      [order("order_1", THREE, { captured_at: "2026-12-11T08:00:00.000Z" })],
      data
    )
    await t.run()
    const first = t.entries.written.length
    expect(await t.run()).toMatchObject({ counts: { written: 0 } })
    expect(t.entries.written.length).toBe(first)

    data.intents.pi_order1 = intent(10)
    expect(await t.run()).toMatchObject({ counts: { written: 3 } })
    expect(fees(t.entries.written.slice(first))).toEqual(["2", "3", "5"])
  })

  it("AC3: a refund that grows or fails later writes the new total once", async () => {
    const data: Parameters<typeof fakeStripe>[0] = {
      intents: { pi_order1: intent(62) },
      refunds: { pi_order1: [refund(1210)] },
    }
    const t = setup(
      [
        order("order_1", [{ id: "ordli_a", total: "2499" }], {
          captured_at: "2026-12-11T08:00:00.000Z",
        }),
      ],
      data
    )
    await t.run()
    data.refunds!.pi_order1 = [refund(1210), refund(1210)]
    await t.run()
    data.refunds!.pi_order1 = [refund(1210, { status: "failed" })]
    await t.run()
    await t.run()
    expect(refunds(t.entries.written).map((e) => e.value)).toEqual([
      "1000",
      "2000",
      "0",
    ])
  })

  it("does not repeat a value an admin already entered, and corrects a different one", async () => {
    const t = setup(
      [order("order_1", THREE)],
      { intents: { pi_order1: intent(7) } },
      [
        // Entered without a store: counts for this store.
        {
          kind: "payment_fee_minor",
          store_id: null,
          order_line_id: "ordli_a",
          value: "1",
        },
        {
          kind: "payment_fee_minor",
          store_id: STORE,
          order_line_id: "ordli_b",
          value: "9",
        },
        // Another store's entry for the same line does not count.
        {
          kind: "payment_fee_minor",
          store_id: "sc_other",
          order_line_id: "ordli_c",
          value: "4",
        },
      ]
    )
    await t.run()
    expect(
      t.entries.written.filter((e) => e.kind === "payment_fee_minor")
    ).toEqual([
      expect.objectContaining({ order_line_id: "ordli_b", value: "2" }),
      expect.objectContaining({ order_line_id: "ordli_c", value: "4" }),
    ])
  })

  describe("AC4: fails closed, writes nothing for the order and holds the date", () => {
    const ORDER_DAY = "2026-12-05T08:00:00.000Z"
    const failing = (over: Partial<RawOrder> = {}, data = {}) =>
      setup(
        [
          order("order_1", [{ id: "ordli_a", total: "1000" }], {
            captured_at: ORDER_DAY,
            ...over,
          }),
        ],
        data
      )

    async function expectClosed(t: ReturnType<typeof setup>, code: string) {
      const r = await t.run()
      expect(
        t.entries.written.filter((e) => e.kind !== "refunds_checked_until")
      ).toEqual([])
      expect(checked(t.entries.written)).toEqual(["2026-12-04"])
      expect(t.logger.lines).toContain(
        `[measurement-stripe] measurement.stripe_blocked ${code}=1`
      )
      expect(r).toMatchObject({ counts: { skipped: 1, written: 1 } })
    }

    it("Stripe error", async () => {
      await expectClosed(
        failing(
          {},
          {
            intents: { pi_order1: new Error("api_connection_error pi_order1") },
          }
        ),
        "stripe_error"
      )
    })

    it("Stripe error while listing refunds", async () => {
      await expectClosed(
        failing(
          {},
          {
            intents: { pi_order1: intent(5) },
            refunds: { pi_order1: new Error("rate_limit") },
          }
        ),
        "stripe_error"
      )
    })

    it("live-mode PaymentIntent", async () => {
      await expectClosed(
        failing({}, { intents: { pi_order1: intent(5, { livemode: true }) } }),
        "live_mode"
      )
    })

    it("non-EUR payment", async () => {
      await expectClosed(
        failing({}, { intents: { pi_order1: intent(5, { currency: "usd" }) } }),
        "not_eur"
      )
    })

    it("non-EUR order", async () => {
      await expectClosed(
        failing(
          { currency_code: "usd" },
          { intents: { pi_order1: intent(5) } }
        ),
        "not_eur"
      )
    })

    it("order without a currency", async () => {
      await expectClosed(
        failing({ currency_code: null }, { intents: { pi_order1: intent(5) } }),
        "not_eur"
      )
    })

    it("missing key: no Stripe read and no row at all", async () => {
      const entries = fakeEntries()
      const logger = fakeLogger()
      const source = fakeOrders([order("order_1", THREE)])
      const r = await syncStripeMeasurement(
        { stripe: null, orders: source, entries: entries.store, logger },
        NOW
      )
      expect(r).toEqual({ status: "no_key" })
      expect(entries.written).toEqual([])
      expect(source.froms).toEqual([])
      expect(logger.lines).toEqual([
        "[measurement-stripe] sync.skipped code=missing_key",
      ])
    })

    it("no PaymentIntent reference on the payment", async () => {
      const o = order("order_1", [{ id: "ordli_a", total: "1000" }], {
        captured_at: ORDER_DAY,
      })
      o.payment_collections![0].payments![0].data = { checkout_url: "x" }
      const t = setup([o], {})
      await expectClosed(t, "no_payment_intent")
    })

    it("an invalid line total", async () => {
      await expectClosed(
        failing(
          { items: [{ id: "ordli_a", total: "-5" }] },
          { intents: { pi_order1: intent(5) } }
        ),
        "invalid_order"
      )
    })

    it("a refund without a tax rate", async () => {
      await expectClosed(
        failing(
          { items: [{ id: "ordli_a", total: "1000", tax_lines: [] }] },
          {
            intents: { pi_order1: intent(5) },
            refunds: { pi_order1: [refund(100)] },
          }
        ),
        "tax_rate_missing"
      )
    })

    it("a storage error while writing", async () => {
      const t = failing({}, { intents: { pi_order1: intent(5) } })
      t.entries.store.fail = true
      const r = await t.run()
      expect(t.entries.written).toEqual([])
      expect(t.logger.lines).toContain(
        "[measurement-stripe] measurement.stripe_blocked storage_error=1"
      )
      // The date write fails too: the store is reported as failed.
      expect(r).toMatchObject({ counts: { stores_failed: 1 } })
    })
  })

  it("finds the PaymentIntent through the Checkout Session when it was not stored", async () => {
    const o = order("order_1", THREE)
    o.payment_collections![0].payments![0].data = {
      checkout_session_id: "cs_test_abc",
    }
    const t = setup([o], {
      sessions: {
        cs_test_abc: { livemode: false, payment_intent: { id: "pi_x" } },
      },
      intents: { pi_x: intent(7) },
    })
    await t.run()
    expect(fees(t.entries.written)).toEqual(["1", "2", "4"])
  })

  it.each([
    [{ livemode: true, payment_intent: "pi_x" }, "live_mode"],
    [{ livemode: false, payment_intent: null }, "no_payment_intent"],
  ])("refuses a Checkout Session %j", async (session, code) => {
    const o = order("order_1", THREE)
    o.payment_collections![0].payments![0].data = {
      checkout_session_id: "cs_test_abc",
    }
    const t = setup([o], {
      sessions: { cs_test_abc: session },
      intents: { pi_x: intent(7) },
    })
    await t.run()
    expect(t.entries.written).toEqual([
      { kind: "refunds_checked_until", store_id: STORE, value: "2026-11-30" },
    ])
    expect(t.logger.lines).toContain(
      `[measurement-stripe] measurement.stripe_blocked ${code}=1`
    )
  })

  it("sums fees and refunds over several captured payments", async () => {
    const o = order("order_1", [{ id: "ordli_a", total: "2499" }])
    o.payment_collections![0].payments!.push({
      ...o.payment_collections![0].payments![0],
      data: { payment_intent_id: "pi_second" },
    })
    const t = setup([o], {
      intents: { pi_order1: intent(30), pi_second: intent(32) },
      refunds: { pi_order1: [refund(605)], pi_second: [refund(605)] },
    })
    await t.run()
    expect(fees(t.entries.written)).toEqual(["62"])
    expect(refunds(t.entries.written)[0].value).toBe("1000")
  })

  it("skips orders that are not ours or not captured, and orders of another store", async () => {
    const unpaid = order("order_2", THREE)
    unpaid.payment_collections![0].status = "not_paid"
    const foreign = order("order_3", THREE, { sales_channel_id: "sc_other" })
    const t = setup([unpaid], {})
    // A source that returns another store's order anyway.
    t.source.orders = async () => [unpaid, foreign]
    await t.run()
    expect(t.entries.written).toEqual([])
    expect(t.stripe.names()).toEqual([])
  })

  it("holds the date entirely when a capture time is unreadable", async () => {
    const t = setup(
      [order("order_1", THREE, { captured_at: "not a date" })],
      {}
    )
    await t.run()
    expect(t.entries.written).toEqual([])
    expect(t.logger.lines).toEqual(
      expect.arrayContaining([
        "[measurement-stripe] measurement.stripe_blocked not_captured=1",
      ])
    )
  })

  const DATED = [
    {
      kind: "refunds_checked_until",
      store_id: STORE,
      order_line_id: null,
      value: "2026-12-01",
    },
  ]
  /** Unix seconds of an ISO time, for the fake refund list. */
  const unix = (iso: string) => Math.floor(Date.parse(iso) / 1000)
  /** A PaymentIntent that names the fixture order's payment session. */
  const tagged = (orderId: string, fee = 7) =>
    intent(fee, { metadata: { session_id: sessionOf(orderId) } })

  it("reads new orders from the date minus the capture lag, and advances an existing date without orders", async () => {
    const t = setup([], {}, DATED)
    await t.run()
    expect(t.source.froms[0]?.toISOString()).toBe(
      new Date(
        Date.parse("2026-12-01T00:00:00Z") - (CAPTURE_LAG_DAYS + 1) * 86400000
      ).toISOString()
    )
    expect(checked(t.entries.written)).toEqual(["2026-12-10"])
    // Same day again: the date is already there.
    await t.run()
    expect(checked(t.entries.written)).toEqual(["2026-12-10"])
  })

  it("writes no date for a store that never had an order, and scans no refunds", async () => {
    const t = setup([], {})
    await t.run()
    expect(t.source.froms).toEqual([null])
    expect(t.entries.written).toEqual([])
    expect(t.stripe.names()).toEqual([])
  })

  it("reads a later refund on a 400-day-old order through the account-wide refund list", async () => {
    const old = order("order_old", [{ id: "ordli_old", total: "2499" }], {
      captured_at: "2025-11-06T10:00:00.000Z",
    })
    const t = setup(
      [old],
      {
        account: [
          refund(1210, {
            payment_intent: piOf("order_old"),
            created: unix("2026-12-08T09:00:00Z"),
          }),
          // Created before the scan window: not returned.
          refund(5, {
            payment_intent: "pi_ancient",
            created: unix("2026-11-01T09:00:00Z"),
          }),
        ],
        intents: { [piOf("order_old")]: tagged("order_old", 62) },
        refunds: {
          [piOf("order_old")]: [
            refund(1210, { payment_intent: piOf("order_old") }),
          ],
        },
      },
      DATED
    )
    await t.run()
    // The scan starts at the earliest date minus the overlap.
    const scan = t.stripe.calls.find(
      (c) => c.name === "refunds.list" && !(c.args[0] as any).payment_intent
    )
    expect((scan!.args[0] as any).created).toEqual({
      gte: unix("2026-12-01T00:00:00Z") - REFUND_SCAN_OVERLAP_DAYS * 86400,
    })
    // Only the refund is written for the old order (its fee was read when it was new).
    expect(t.entries.written).toEqual([
      {
        kind: "refund_minor",
        store_id: STORE,
        order_id: "order_old",
        order_line_id: "ordli_old",
        value: "1000",
      },
      { kind: "refunds_checked_until", store_id: STORE, value: "2026-12-10" },
    ])
    // A rerun writes nothing new.
    await t.run()
    expect(t.entries.written).toHaveLength(2)
  })

  it("lowers the date when an older order's refund needs a person", async () => {
    const t = setup(
      [order("order_1", THREE, { captured_at: "2026-11-20T08:00:00.000Z" })],
      {
        account: [
          refund(1, {
            payment_intent: { id: "pi_order1" },
            created: unix("2026-12-05T00:00:00Z"),
          }),
        ],
        intents: { pi_order1: tagged("order_1") },
        refunds: { pi_order1: [refund(1)] },
      },
      DATED
    )
    await t.run()
    expect(t.entries.written).toEqual([
      { kind: "refunds_checked_until", store_id: STORE, value: "2026-11-19" },
    ])
    expect(t.logger.lines).toContain(
      "[measurement-stripe] measurement.stripe_blocked refund_needs_split=1"
    )
  })

  it("ignores refunds whose PaymentIntent is not ours", async () => {
    const otherStore = order("order_x", THREE, {
      sales_channel_id: "sc_undated",
      captured_at: "2026-11-20T08:00:00.000Z",
    })
    const newer = order("order_new", [{ id: "ordli_n", total: "100" }], {
      captured_at: "2026-12-05T08:00:00.000Z",
    })
    const at = unix("2026-12-05T00:00:00Z")
    const t = setup(
      [otherStore, newer],
      {
        account: [
          refund(1, { payment_intent: null, created: at }),
          refund(1, { created: at }),
          refund(1, { payment_intent: "pi_nometa", created: at }),
          refund(1, { payment_intent: "pi_foreign", created: at }),
          refund(1, { payment_intent: piOf("order_x"), created: at }),
          refund(1, { payment_intent: piOf("order_new"), created: at }),
          refund(2, { payment_intent: piOf("order_new"), created: at }),
        ],
        intents: {
          pi_nometa: intent(1),
          pi_foreign: intent(1, { metadata: { session_id: "sess_other_app" } }),
          [piOf("order_x")]: tagged("order_x"),
          [piOf("order_new")]: tagged("order_new", 3),
        },
        refunds: { [piOf("order_new")]: [refund(121)] },
      },
      DATED
    )
    t.source.storeIds = async () => [STORE, "sc_undated"]
    await t.run()
    // The newer order is read once, as a new order (fee and refund); the
    // undated store's order is read as new there; nothing else is written.
    expect(t.entries.written.filter((e) => e.store_id === STORE)).toEqual([
      expect.objectContaining({ kind: "payment_fee_minor", value: "3" }),
      expect.objectContaining({ kind: "refund_minor", value: "100" }),
      { kind: "refunds_checked_until", store_id: STORE, value: "2026-12-10" },
    ])
    expect(refunds(t.entries.written)).toHaveLength(1)
    expect(
      t.entries.written
        .filter((e) => e.store_id === "sc_undated")
        .map((e) => e.kind)
    ).toEqual([
      "payment_fee_minor",
      "payment_fee_minor",
      "payment_fee_minor",
      "refunds_checked_until",
    ])
  })

  it("holds every dated store when a refund of ours maps to no captured order", async () => {
    const unpaid = order("order_unpaid", THREE, {
      captured_at: "2026-11-20T08:00:00.000Z",
    })
    unpaid.payment_collections![0].status = "not_paid"
    const at = unix("2026-12-05T00:00:00Z")
    const t = setup(
      [
        unpaid,
        order("order_u", [{ id: "ordli_u", total: "100" }], {
          sales_channel_id: "sc_undated",
        }),
      ],
      {
        account: [
          refund(1, { payment_intent: "pi_lost", created: at }),
          refund(1, { payment_intent: "not a pi", created: at }),
          refund(1, { payment_intent: piOf("order_unpaid"), created: at }),
        ],
        intents: {
          pi_lost: intent(1, {
            metadata: { session_id: "payses_01ZZZZZZZZZZZZZZZZZZZZZZZZ" },
          }),
          [piOf("order_unpaid")]: tagged("order_unpaid"),
          [piOf("order_u")]: intent(1),
        },
      },
      DATED
    )
    t.source.storeIds = async () => [STORE, "sc_undated"]
    await t.run()
    // The dated store keeps its date; the undated one still gets its first.
    expect(t.entries.written.filter((e) => e.store_id === STORE)).toEqual([])
    expect(checked(t.entries.written)).toEqual(["2026-12-10"])
    expect(t.logger.lines).toContain(
      "[measurement-stripe] measurement.stripe_blocked refund_unmapped=3"
    )
  })

  it("scans from the earliest date of all stores and skips orders without a store", async () => {
    const stray = order("order_s", THREE, {
      sales_channel_id: null,
      captured_at: "2026-11-01T08:00:00.000Z",
    })
    const t = setup(
      [stray],
      {
        account: [
          refund(1, {
            payment_intent: piOf("order_s"),
            created: unix("2026-12-01T00:00:00Z"),
          }),
        ],
        intents: { [piOf("order_s")]: tagged("order_s") },
      },
      [
        ...DATED,
        {
          kind: "refunds_checked_until",
          store_id: "sc_b",
          order_line_id: null,
          value: "2026-11-20",
        },
        {
          kind: "refunds_checked_until",
          store_id: "sc_c",
          order_line_id: null,
          value: "2026-12-05",
        },
      ]
    )
    t.source.storeIds = async () => [STORE, "sc_b", "sc_c"]
    await t.run()
    const scan = t.stripe.calls.find((c) => (c.args[0] as any)?.created)
    expect((scan!.args[0] as any).created.gte).toBe(
      unix("2026-11-20T00:00:00Z") - REFUND_SCAN_OVERLAP_DAYS * 86400
    )
    expect(refunds(t.entries.written)).toEqual([])
    expect(checked(t.entries.written)).toEqual([
      "2026-12-10",
      "2026-12-10",
      "2026-12-10",
    ])
  })

  it("holds every dated store when the refund scan fails, but not an undated one", async () => {
    const t = setup(
      [
        order("order_u", [{ id: "ordli_u", total: "100" }], {
          sales_channel_id: "sc_undated",
        }),
      ],
      {
        account: new Error("api_error"),
        intents: { [piOf("order_u")]: intent(1) },
      },
      DATED
    )
    t.source.storeIds = async () => [STORE, "sc_undated"]
    await t.run()
    expect(checked(t.entries.written)).toEqual(["2026-12-10"])
    expect(t.entries.written.slice(-1)[0]).toMatchObject({
      store_id: "sc_undated",
    })
    expect(t.logger.lines).toEqual(
      expect.arrayContaining([
        "[measurement-stripe] refund_scan.failed code=refund_scan_failed",
        "[measurement-stripe] measurement.stripe_blocked refund_scan_failed=1",
      ])
    )
  })

  it("logs one blocked line per store with counts per reason", async () => {
    const day = { captured_at: "2026-12-05T08:00:00.000Z" }
    const t = setup(
      [
        order("order_1", THREE, { currency_code: "usd", ...day }),
        order("order_2", THREE, { currency_code: "gbp", ...day }),
        order("order_3", THREE, day),
        order("order_4", THREE, day),
      ],
      {
        intents: {
          [piOf("order_3")]: intent(1, { status: "processing" }),
          [piOf("order_4")]: intent(1),
        },
        refunds: { [piOf("order_4")]: [refund(1, { status: "pending" })] },
      }
    )
    await t.run()
    const blocked = t.logger.lines.filter((l) => l.includes("stripe_blocked"))
    expect(blocked).toEqual([
      "[measurement-stripe] measurement.stripe_blocked not_eur=2 payment_not_succeeded=1 refund_pending=1",
    ])
    expect(checked(t.entries.written)).toEqual(["2026-12-04"])
  })

  it("reads each PaymentIntent of an order once, even when two payments share it", async () => {
    const o = order("order_1", [{ id: "ordli_a", total: "2499" }])
    const first = o.payment_collections![0].payments![0]
    o.payment_collections![0].payments!.push(
      { ...first },
      { ...first, data: { checkout_session_id: "cs_test_same" } }
    )
    const t = setup([o], {
      intents: { pi_order1: intent(62) },
      refunds: { pi_order1: [refund(1210)] },
      sessions: {
        cs_test_same: { livemode: false, payment_intent: "pi_order1" },
      },
    })
    await t.run()
    expect(fees(t.entries.written)).toEqual(["62"])
    expect(refunds(t.entries.written)[0].value).toBe("1000")
    expect(
      t.stripe.names().filter((n) => n === "paymentIntents.retrieve")
    ).toHaveLength(1)
    expect(t.stripe.names().filter((n) => n === "refunds.list")).toHaveLength(1)
  })

  it("logs a failing store and goes on with the next one", async () => {
    const t = setup([order("order_1", THREE)], {
      intents: { pi_order1: intent(7) },
    })
    t.source.storeIds = async () => ["sc_broken", STORE]
    const orders = t.source.orders.bind(t.source)
    t.source.orders = async (store, from) => {
      if (store === "sc_broken") throw new Error("db sc_broken")
      return orders(store, from)
    }
    const r = await t.run()
    expect(r).toMatchObject({
      counts: { stores: 2, stores_failed: 1, written: 4 },
    })
    expect(t.logger.lines).toContain(
      "[measurement-stripe] store.failed code=unknown"
    )
  })

  it("AC5: touches only retrieve and list on a client that throws on anything else", async () => {
    const o2 = order("order_2", [{ id: "ordli_d", total: "100" }], {
      captured_at: "2026-12-05T08:00:00.000Z",
    })
    o2.payment_collections![0].payments![0].data = {
      checkout_session_id: "cs_test_1",
    }
    const old = order("order_old", [{ id: "ordli_o", total: "100" }], {
      captured_at: "2026-11-01T08:00:00.000Z",
    })
    const t = setup(
      [
        order("order_1", THREE, { captured_at: "2026-12-05T08:00:00.000Z" }),
        o2,
        old,
      ],
      {
        account: [
          refund(5, {
            payment_intent: piOf("order_old"),
            created: unix("2026-12-03T00:00:00Z"),
          }),
        ],
        intents: {
          pi_order1: intent(7),
          pi_2: intent(1),
          [piOf("order_old")]: tagged("order_old", 1),
        },
        refunds: { pi_order1: [refund(100)], [piOf("order_old")]: [refund(5)] },
        sessions: { cs_test_1: { livemode: false, payment_intent: "pi_2" } },
      },
      DATED
    )
    await t.run()
    expect(t.stripe.forbidden).toEqual([])
    expect(new Set(t.stripe.names())).toEqual(
      new Set([
        "paymentIntents.retrieve",
        "refunds.list",
        "checkout.sessions.retrieve",
      ])
    )
    // The fake really refuses a write, so a write could never pass silently.
    const raw = fakeStripeRaw({})
    expect(() => raw.client.refunds.create).toThrow(
      "forbidden Stripe access: refunds.create"
    )
    expect(() => raw.client.paymentIntents.capture).toThrow()
    expect(raw.forbidden).toEqual(["refunds.create", "paymentIntents.capture"])
  })

  it("AC6: logs contain no IDs and no amounts, only codes and counts", async () => {
    const t = setup(
      [
        order("order_1", THREE),
        order("order_2", [{ id: "ordli_d", total: "1234" }], {
          currency_code: "usd",
        }),
        order("order_3", [{ id: "ordli_e", total: "999" }]),
      ],
      {
        intents: {
          pi_order1: intent(7),
          pi_order3: new Error("No such payment_intent: pi_order3 amount 999"),
        },
        refunds: { pi_order1: [refund(4321)] },
      }
    )
    await t.run()
    expect(t.logger.lines.length).toBeGreaterThanOrEqual(2)
    for (const l of t.logger.lines) {
      expect(l).toMatch(LOG_LINE)
      expect(l).not.toMatch(/order_|ordli_|pi_|cs_|sc_|1234|4321|999/)
      const code = /code=([a-z_]+)/.exec(l)?.[1]
      if (code) expect(SKIP_CODES).toContain(code)
    }
  })
})
