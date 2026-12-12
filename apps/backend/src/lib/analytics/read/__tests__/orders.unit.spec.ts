import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../checkout/constants"
import {
  CAPTURE_LAG_MS,
  INVALID,
  marketRegionIds,
  minorOf,
  orderLinesFrom,
  readOrderLines,
  vatBpOf,
} from "../orders"
import { fakeSource, order, REGIONS } from "./fake"

const OCT = {
  store_id: "sc_1",
  market: "nl" as const,
  region_ids: ["reg_nl"],
  start: new Date("2026-09-30T22:00:00Z"),
  end: new Date("2026-10-31T23:00:00Z"),
}

describe("minorOf", () => {
  it("turns Medusa major units into cents", () => {
    expect(minorOf(24.99)).toBe("2499")
    expect(minorOf("12.95")).toBe("1295")
    expect(minorOf(0)).toBe("0")
    expect(minorOf({ numeric: 25.9 })).toBe("2590")
    expect(minorOf("12.950")).toBe("1295")
    expect(minorOf("7")).toBe("700")
    expect(minorOf(25.900000000000002)).toBe("2590")
  })
  it("never rounds a sub-cent amount", () => {
    for (const v of ["19.995", "1.005", 19.995, { value: "0.001" }, "1.0001"])
      expect(minorOf(v)).toBeNull()
  })
  it("refuses what is not a non-negative amount", () => {
    for (const v of [
      null,
      undefined,
      "",
      " ",
      "abc",
      -1,
      Infinity,
      {},
      [],
      1e20,
      true,
    ])
      expect(minorOf(v)).toBeNull()
  })
})

describe("vatBpOf", () => {
  it("sums tax rates in basis points", () => {
    expect(vatBpOf([{ rate: 21 }])).toBe("2100")
    expect(vatBpOf([{ rate: 19 }, { rate: 0.5 }])).toBe("1950")
  })
  it("is null without a tax line and invalid for a bad rate", () => {
    expect(vatBpOf([])).toBeNull()
    expect(vatBpOf(null)).toBeNull()
    expect(vatBpOf([{ rate: "x" }])).toBe(INVALID)
    expect(vatBpOf([{ rate: -1 }])).toBe(INVALID)
  })
})

describe("marketRegionIds", () => {
  it("keeps EUR regions of exactly one market", () => {
    const regions = [
      ...REGIONS,
      { id: "reg_both", currency_code: "eur", countries: ["nl", "de"] },
      { id: "reg_usd", currency_code: "usd", countries: ["nl"] },
      { id: "reg_be", currency_code: "EUR", countries: ["be", "NL"] },
    ]
    expect(marketRegionIds(regions, "nl")).toEqual(["reg_nl", "reg_be"])
    expect(marketRegionIds(regions, "de")).toEqual(["reg_de"])
  })
})

describe("orderLinesFrom", () => {
  it("reads a captured order as lines with the capture time", () => {
    const r = orderLinesFrom([order()], OCT)
    expect(r.lines).toEqual([
      {
        order_id: "order_1",
        line_id: "line_1",
        product_id: "prod_1",
        variant_id: "variant_1",
        store_id: "sc_1",
        market: "nl",
        captured_at: "2026-10-01T10:00:00.000Z",
        quantity: 1,
        total: "2499",
        currency: "eur",
        vat_bp: "2100",
      },
    ])
    expect(r.orders.get("order_1")).toEqual({
      order_id: "order_1",
      captured_at: "2026-10-01T10:00:00.000Z",
      order_total: "2499",
      customer_paid_shipping: false,
      shipping_methods: null,
    })
  })

  it("counts an order once when it is read twice (test 1)", () => {
    const r = orderLinesFrom([order(), order()], OCT)
    expect(r.lines).toHaveLength(1)
    expect(r.orders.size).toBe(1)
  })

  it("never counts an unpaid, failed, uncaptured or foreign-provider order (test 1)", () => {
    let n = 0
    const pay = (status: string, p: Record<string, unknown>) =>
      order({
        id: `order_x${++n}`,
        payment_collections: [
          {
            status,
            payments: [
              {
                provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
                captured_at: "2026-10-01T10:00:00Z",
                amount: 24.99,
                ...p,
              },
            ],
          },
        ],
      })
    const orders = [
      pay("not_paid", {}),
      pay("awaiting", {}),
      pay("authorized", {}),
      pay("canceled", {}),
      pay("completed", { captured_at: null }),
      pay("completed", { provider_id: "pp_paypal_paypal" }),
      pay("completed", { captured_at: "not a time" }),
      order({ id: "order_y1", payment_collections: [] }),
      order({ id: "order_y2", payment_collections: undefined }),
    ]
    const r = orderLinesFrom(orders, OCT)
    expect(r.lines).toEqual([])
    // The foreign provider's order is flagged, not silently skipped (4.7.1).
    expect(r.unknown_providers).toEqual(new Map([["pp_paypal_paypal", 1]]))
    expect(r.providers).toEqual(new Map())
    // A captured payment with an unreadable time is flagged, not dropped.
    expect(r.unreadable_capture_orders).toBe(1)
  })

  it("checks the provider before the capture time, and sums captured money per provider", () => {
    const pay = (id: string, payments: Record<string, unknown>[]) =>
      order({
        id,
        items: [{ ...order().items![0], id: `line_${id}` }],
        payment_collections: [
          { status: "completed", payments: payments as any },
        ],
      })
    const r = orderLinesFrom(
      [
        pay("order_u", [
          { provider_id: "pp_odd", captured_at: "garbage", amount: 1 },
        ]),
        pay("order_s1", [
          {
            provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
            captured_at: "2026-10-01T10:00:00Z",
            amount: 10,
          },
        ]),
        pay("order_s2", [
          {
            provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
            captured_at: "2026-10-02T10:00:00Z",
            amount: "2.50",
          },
        ]),
        pay("order_m", [
          {
            provider_id: "pp_system_default",
            captured_at: "2026-10-02T10:00:00Z",
            amount: "1.005",
          },
        ]),
      ],
      OCT
    )
    expect(r.unknown_providers).toEqual(new Map([["pp_odd", 1]]))
    expect(r.provider_captured).toEqual(
      new Map<string, bigint | null>([
        [STRIPE_CHECKOUT_PROVIDER_ID, 1250n],
        ["pp_system_default", null],
      ])
    )
  })

  it("counts Stripe Checkout and Medusa system payments and names them (4.7.1)", () => {
    const via = (id: string, provider_id: string) =>
      order({
        id,
        items: [{ ...order().items![0], id: `line_${id}` }],
        payment_collections: [
          {
            status: "completed",
            payments: [
              {
                provider_id,
                captured_at: "2026-10-01T10:00:00Z",
                amount: 24.99,
              },
            ],
          },
        ],
      })
    const r = orderLinesFrom(
      [
        via("order_s", STRIPE_CHECKOUT_PROVIDER_ID),
        via("order_m", "pp_system_default"),
        via("order_m2", "pp_system_default"),
      ],
      OCT
    )
    expect(r.lines.map((l) => l.order_id).sort()).toEqual([
      "order_m",
      "order_m2",
      "order_s",
    ])
    expect(r.providers).toEqual(
      new Map([
        [STRIPE_CHECKOUT_PROVIDER_ID, 1],
        ["pp_system_default", 2],
      ])
    )
    expect(r.unknown_providers.size).toBe(0)
  })

  it("refuses a whole order when one captured payment is of an unknown provider", () => {
    const mixed = order({
      payment_collections: [
        {
          status: "completed",
          payments: [
            {
              provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
              captured_at: "2026-10-01T10:00:00Z",
              amount: 20,
            },
            {
              provider_id: "pp_giftcard_x",
              captured_at: "2026-10-01T10:05:00Z",
              amount: 4.99,
            },
          ],
        },
      ],
    })
    const r = orderLinesFrom([mixed], OCT)
    expect(r.lines).toEqual([])
    expect(r.orders.size).toBe(0)
    expect(r.unknown_providers).toEqual(new Map([["pp_giftcard_x", 1]]))
  })

  it("flags only orders of the scope and period, and never shows an ID-like provider", () => {
    const foreign = (id: string, provider_id: string, captured_at: string) =>
      order({
        id,
        payment_collections: [
          {
            status: "completed",
            payments: [{ provider_id, captured_at, amount: 24.99 }],
          },
        ],
      })
    const r = orderLinesFrom(
      [
        foreign("order_a", "pp_x", "2026-11-05T10:00:00Z"), // after the period
        foreign("order_b", "order_01ABCDEF", "2026-10-02T10:00:00Z"),
        foreign("order_c", "bad provider!", "2026-10-02T10:00:00Z"),
        {
          ...foreign("order_d", "pp_x", "2026-10-02T10:00:00Z"),
          sales_channel_id: "sc_2",
        },
      ],
      OCT
    )
    expect(r.unknown_providers).toEqual(new Map([["unreadable", 2]]))
  })

  it("keeps counting a cancelled order with a captured payment", () => {
    // Captured money stays captured: our provider refuses refunds (spike 1.2).
    const cancelled = {
      ...order(),
      status: "canceled",
      canceled_at: "2026-10-02T00:00:00Z",
    }
    expect(orderLinesFrom([cancelled], OCT).lines).toHaveLength(1)
  })

  it("refuses more than 10,000 order lines without a partial result", () => {
    const items = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `l${i}`,
        product_id: "prod_1",
        variant_id: "variant_1",
        quantity: 1,
        total: 1,
      }))
    expect(
      orderLinesFrom([order({ items: items(10_000) })], OCT).lines
    ).toHaveLength(10_000)
    expect(() =>
      orderLinesFrom([order({ items: items(10_001) })], OCT)
    ).toThrow(
      expect.objectContaining({ code: "period_too_large", status: 422 })
    )
  })

  it("keeps stores, markets and currencies apart (test 2)", () => {
    const r = orderLinesFrom(
      [
        order({ id: "order_sc2", sales_channel_id: "sc_2" }),
        order({ id: "order_de", region_id: "reg_de" }),
        order({ id: "order_usd", currency_code: "usd" }),
        order({ id: "order_none", sales_channel_id: null, region_id: null }),
      ],
      OCT
    )
    expect(r.lines).toEqual([])
  })

  it("uses Amsterdam period boundaries on the capture time", () => {
    const r = orderLinesFrom(
      [
        order({ id: "o_in_first" }, "2026-09-30T22:00:00.000Z"),
        order({ id: "o_before" }, "2026-09-30T21:59:59.999Z"),
        order({ id: "o_in_last" }, "2026-10-31T22:59:59.999Z"),
        order({ id: "o_after" }, "2026-10-31T23:00:00.000Z"),
      ],
      OCT
    )
    expect(r.lines.map((l) => l.order_id)).toEqual(["o_in_first", "o_in_last"])
  })

  it("takes the earliest capture and sums the captured amounts", () => {
    const r = orderLinesFrom(
      [
        order({
          payment_collections: [
            {
              status: "completed",
              payments: [
                {
                  provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
                  captured_at: "2026-10-02T00:00:00Z",
                  amount: 10,
                },
                {
                  provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
                  captured_at: "2026-10-01T00:00:00Z",
                  amount: "4.99",
                },
              ],
            },
          ],
        }),
      ],
      OCT
    )
    expect(r.orders.get("order_1")).toMatchObject({
      captured_at: "2026-10-01T00:00:00.000Z",
      order_total: "1499",
    })
  })

  it("marks customer-paid or unreadable shipping and an unreadable total", () => {
    const r = orderLinesFrom(
      [
        order({ id: "o_ship", shipping_total: 4.95 }),
        order({
          id: "o_bad",
          shipping_total: null,
          payment_collections: [
            {
              status: "completed",
              payments: [
                {
                  provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
                  captured_at: "2026-10-01T10:00:00Z",
                  amount: "x",
                },
              ],
            },
          ],
        }),
      ],
      OCT
    )
    expect(r.orders.get("o_ship")?.customer_paid_shipping).toBe(true)
    expect(r.orders.get("o_bad")).toMatchObject({
      customer_paid_shipping: true,
      order_total: null,
    })
  })

  it("passes malformed line values on and skips lines without a product", () => {
    const r = orderLinesFrom(
      [
        order({
          items: [
            {
              id: "l_bad",
              product_id: "prod_1",
              variant_id: "variant_1",
              quantity: undefined,
              total: -5,
              tax_lines: [],
            },
            {
              id: "l_noprod",
              product_id: null,
              variant_id: "variant_1",
              quantity: 1,
              total: 1,
            },
            {
              id: "l_novar",
              product_id: "prod_1",
              variant_id: null,
              quantity: 1,
              total: 1,
            },
          ],
        }),
        order({ id: "order_2", items: undefined }),
      ],
      OCT
    )
    expect(r.skipped_lines).toBe(2)
    expect(r.lines).toEqual([
      expect.objectContaining({
        line_id: "l_bad",
        quantity: 0,
        total: INVALID,
        vat_bp: null,
      }),
    ])
  })

  it("sorts lines by capture time, then line ID", () => {
    const r = orderLinesFrom(
      [
        order(
          {
            id: "o_late",
            items: [
              {
                id: "b",
                product_id: "p",
                variant_id: "v",
                quantity: 1,
                total: 1,
              },
            ],
          },
          "2026-10-03T00:00:00Z"
        ),
        order({
          id: "o_early",
          items: [
            {
              id: "z",
              product_id: "p",
              variant_id: "v",
              quantity: 1,
              total: 1,
            },
            {
              id: "a",
              product_id: "p",
              variant_id: "v",
              quantity: 1,
              total: 1,
            },
          ],
        }),
      ],
      OCT
    )
    expect(r.lines.map((l) => l.line_id)).toEqual(["a", "z", "b"])
  })
})

describe("readOrderLines", () => {
  it("asks for the store's market regions with a capture lag", async () => {
    const { source, calls } = fakeSource()
    const orders = jest.spyOn(source, "orders")
    const r = await readOrderLines(source, {
      store_id: "sc_1",
      market: "nl",
      from: "2026-10-01",
      to: "2026-10-31",
    })
    expect(r.lines).toHaveLength(1)
    expect(calls).toEqual(["orders:sc_1:reg_nl"])
    expect(orders).toHaveBeenCalledWith({
      store_id: "sc_1",
      region_ids: ["reg_nl"],
      created_from: new Date(
        Date.parse("2026-09-30T22:00:00Z") - CAPTURE_LAG_MS
      ),
      created_to: new Date("2026-10-31T23:00:00Z"),
    })
  })
  it("reads no orders when no region serves the market", async () => {
    const { source, calls } = fakeSource({ regions: [] })
    const r = await readOrderLines(source, {
      store_id: "sc_1",
      market: "nl",
      from: "2026-10-01",
      to: "2026-10-31",
    })
    expect(r).toEqual({
      lines: [],
      orders: new Map(),
      skipped_lines: 0,
      providers: new Map(),
      provider_captured: new Map(),
      unreadable_capture_orders: 0,
      unknown_providers: new Map(),
    })
    expect(calls).toEqual([])
  })
})
