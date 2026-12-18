import { contribution } from "../../../validation/commercial"
import { STRIPE_CHECKOUT_PROVIDER_ID } from "../../../checkout/constants"
import {
  buildMeasurement,
  feeShares,
  orderShippingNet,
  shippingShares,
} from "../report"
import type { RawOrder } from "../ports"
import { INVALID } from "../orders"
import type { LineCosts } from "../costs"
import type { OrderLineInput } from "../../types"
import {
  entry,
  fakeSource,
  history,
  input,
  INPUTS,
  ledgerEntry,
  order,
} from "./fake"

const OCT = {
  store_id: "sc_1",
  market: "nl" as const,
  from: "2026-10-01",
  to: "2026-10-31",
}
/** More than 30 days after every October capture: settled. */
const NOW = new Date("2026-12-05T00:00:00Z")
const CHECKED = { sc_1: "2026-11-30" }

/** € 24.99 incl. 21 %, cost 8.00, shipping 3.95, fee ceil(1.5 % of 24.99) + 0.25 = 0.63. */
const ONE_LINE = Number(
  contribution({
    gross_price: 2499n,
    vat_bp: 2100n,
    net_cost: 800n,
    shipping_cost: 395n,
    fee_bp: 150n,
    fee_fixed: 25n,
  }).contribution
)

describe("buildMeasurement", () => {
  it("one line with one unit equals contribution-v1 (test 4)", async () => {
    const { source } = fakeSource({ checked: CHECKED })
    const m = await buildMeasurement(source, OCT, NOW)
    expect(m).toMatchObject({
      store_id: "sc_1",
      market: "nl",
      from: "2026-10-01",
      to: "2026-10-31",
      time_zone: "Europe/Amsterdam",
      period_start: "2026-09-30T22:00:00.000Z",
      period_end: "2026-10-31T23:00:00.000Z",
      rule_version: "measurement-v1",
      formula_id: "order-contribution-v2",
      generated_at: NOW.toISOString(),
      test_data: true,
      skipped_lines: 0,
    })
    expect(m.products).toEqual([
      expect.objectContaining({
        product_id: "prod_1",
        store_id: "sc_1",
        market: "nl",
        paid_orders: 1,
        settled_orders: 1,
        units: 1,
        revenue: "2499",
        contribution_total: String(ONE_LINE),
        complete_lines: 1,
        total_lines: 1,
        verdict: "not_enough_data",
        label: "estimated",
        reasons: [],
        test_data: true,
      }),
    ])
  })

  it("counts a paid order once, also when read twice (test 1)", async () => {
    const { source } = fakeSource({
      checked: CHECKED,
      orders: [order(), order()],
    })
    const [p] = (await buildMeasurement(source, OCT, NOW)).products
    expect(p).toMatchObject({ paid_orders: 1, units: 1, total_lines: 1 })
  })

  it("never counts an unpaid order (test 1)", async () => {
    const unpaid = order({
      id: "order_unpaid",
      payment_collections: [
        {
          status: "awaiting",
          payments: [
            {
              provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
              captured_at: null,
              amount: 24.99,
            },
          ],
        },
      ],
    })
    const { source } = fakeSource({ orders: [unpaid] })
    expect((await buildMeasurement(source, OCT, NOW)).products).toEqual([])
  })

  it("never mixes two stores or two markets (test 2)", async () => {
    const orders = [
      order(),
      order({
        id: "o_sc2",
        sales_channel_id: "sc_2",
        items: [
          {
            id: "l_sc2",
            product_id: "prod_1",
            variant_id: "variant_1",
            quantity: 5,
            total: 100,
            tax_lines: [{ rate: 21 }],
          },
        ],
      }),
      order({
        id: "o_de",
        region_id: "reg_de",
        items: [
          {
            id: "l_de",
            product_id: "prod_1",
            variant_id: "variant_1",
            quantity: 7,
            total: 100,
            tax_lines: [{ rate: 19 }],
          },
        ],
      }),
    ]
    const { source } = fakeSource({
      orders,
      inputs: [...INPUTS, input("payment_fee_bp", "150", { market: "de" })],
    })
    const units = async (store_id: string, market: "nl" | "de") =>
      (
        await buildMeasurement(source, { ...OCT, store_id, market }, NOW)
      ).products.map((p) => [p.store_id, p.market, p.units])
    expect(await units("sc_1", "nl")).toEqual([["sc_1", "nl", 1]])
    expect(await units("sc_2", "nl")).toEqual([["sc_2", "nl", 5]])
    expect(await units("sc_1", "de")).toEqual([["sc_1", "de", 7]])
    expect(await units("sc_2", "de")).toEqual([])
  })

  it("a later cost, shipping or VAT change does not change an older order (test 5)", async () => {
    const before = await buildMeasurement(
      fakeSource({ checked: CHECKED }).source,
      OCT,
      NOW
    )
    const later = "2026-11-02T00:00:00Z"
    const { source } = fakeSource({
      checked: CHECKED,
      history: [
        history(),
        history({ id: "scost_9", new_amount_minor: "1500", created_at: later }),
      ],
      inputs: [
        ...INPUTS,
        input("shipping_cost_minor", "990", { entered_at: later }),
        input("payment_fee_bp", "900", { entered_at: later }),
        input("payment_fee_fixed_minor", "90", { entered_at: later }),
      ],
      // A VAT change touches new orders only; this order keeps its tax line.
    })
    expect(await buildMeasurement(source, OCT, NOW)).toEqual(before)
  })

  it("refunds: unknown until checked, 0 after a check, a late refund lowers the month (test 7)", async () => {
    const product = async (over: Parameters<typeof fakeSource>[0]) =>
      (await buildMeasurement(fakeSource(over).source, OCT, NOW)).products[0]
    expect(await product({})).toMatchObject({
      contribution_total: null,
      contribution_complete_lines: null,
      label: "incomplete",
      reasons: ["refunds_not_checked"],
    })
    expect((await product({ checked: CHECKED })).contribution_total).toBe(
      String(ONE_LINE)
    )
    const refunded = await product({
      checked: CHECKED,
      entries: [
        entry({ value: "500", entered_at: new Date("2026-12-01T00:00:00Z") }),
      ],
    })
    expect(refunded.contribution_total).toBe(String(ONE_LINE - 500))
  })

  it("is delayed before settling and actual with entered values after", async () => {
    const recent = await buildMeasurement(
      fakeSource({ checked: { sc_1: "2026-10-31" } }).source,
      OCT,
      new Date("2026-10-20T00:00:00Z")
    )
    expect(recent.products[0]).toMatchObject({
      settled_orders: 0,
      label: "delayed",
    })
    const actual = await buildMeasurement(
      fakeSource({
        checked: CHECKED,
        entries: [
          entry({ id: "m1", kind: "supplier_cost_minor", value: "800" }),
          entry({ id: "m2", kind: "shipping_cost_minor", value: "395" }),
          entry({ id: "m3", kind: "payment_fee_minor", value: "63" }),
        ],
      }).source,
      OCT,
      NOW
    )
    expect(actual.products[0]).toMatchObject({
      label: "actual",
      contribution_total: String(ONE_LINE),
    })
  })

  it("splits the fee once per order over the lines; customer-paid shipping is incomplete", async () => {
    const two = order({
      shipping_total: 4.95,
      items: [
        {
          id: "l_a",
          product_id: "prod_a",
          variant_id: "variant_1",
          quantity: 2,
          total: 20,
          tax_lines: [{ rate: 21 }],
        },
        {
          id: "l_b",
          product_id: "prod_b",
          variant_id: "variant_1",
          quantity: 1,
          total: 9.99,
          tax_lines: [{ rate: 21 }],
        },
      ],
      payment_collections: [
        {
          status: "completed",
          payments: [
            {
              provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
              captured_at: "2026-10-01T10:00:00Z",
              amount: 34.94,
            },
          ],
        },
      ],
    })
    const m = await buildMeasurement(
      fakeSource({ checked: CHECKED, orders: [two] }).source,
      OCT,
      NOW
    )
    expect(m.products.map((p) => [p.product_id, p.reasons])).toEqual([
      ["prod_a", ["customer_paid_shipping"]],
      ["prod_b", ["customer_paid_shipping"]],
    ])
  })

  it("a partly entered order fee leaves the other lines incomplete", async () => {
    const two = order({
      items: [
        {
          id: "l_a",
          product_id: "prod_a",
          variant_id: "variant_1",
          quantity: 1,
          total: 20,
          tax_lines: [{ rate: 21 }],
        },
        {
          id: "l_b",
          product_id: "prod_b",
          variant_id: "variant_1",
          quantity: 1,
          total: 10,
          tax_lines: [{ rate: 21 }],
        },
      ],
      payment_collections: [
        {
          status: "completed",
          payments: [
            {
              provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
              captured_at: "2026-10-01T10:00:00Z",
              amount: 30,
            },
          ],
        },
      ],
    })
    const { source, calls } = fakeSource({
      checked: CHECKED,
      orders: [two],
      entries: [
        entry({
          id: "m1",
          kind: "payment_fee_minor",
          order_line_id: "l_a",
          value: "100",
        }),
      ],
    })
    const m = await buildMeasurement(source, OCT, NOW)
    expect(m.products.map((p) => [p.product_id, p.reasons, p.label])).toEqual([
      ["prod_a", [], "estimated"],
      ["prod_b", ["payment_fee_missing"], "incomplete"],
    ])
    // Entries are read for the report's store only.
    expect(calls.filter((x) => x.startsWith("entriesAsOf"))).toEqual([
      "entriesAsOf:supplier_cost_minor:sc_1",
      "entriesAsOf:shipping_cost_minor:sc_1",
      "entriesAsOf:payment_fee_minor:sc_1",
    ])
  })

  it("a sub-cent amount makes every line of that order invalid, never rounded", async () => {
    const two = order({
      items: [
        {
          id: "l_a",
          product_id: "prod_a",
          variant_id: "variant_1",
          quantity: 1,
          total: "19.995",
          tax_lines: [{ rate: 21 }],
        },
        {
          id: "l_b",
          product_id: "prod_b",
          variant_id: "variant_1",
          quantity: 1,
          total: 10,
          tax_lines: [{ rate: 21 }],
        },
      ],
    })
    const m = await buildMeasurement(
      fakeSource({ checked: CHECKED, orders: [two] }).source,
      OCT,
      NOW
    )
    expect(m.products.map((p) => [p.product_id, p.revenue, p.reasons])).toEqual(
      [
        ["prod_a", "0", ["invalid_line"]],
        ["prod_b", "1000", ["invalid_line"]],
      ]
    )
  })

  it("never throws on malformed Medusa data", async () => {
    const bad = order({
      items: [
        {
          id: "l_bad",
          product_id: "prod_1",
          variant_id: "variant_1",
          quantity: 1.5,
          total: "x",
          tax_lines: [{ rate: 21 }],
        },
      ],
    })
    const m = await buildMeasurement(
      fakeSource({ checked: CHECKED, orders: [bad] }).source,
      OCT,
      NOW
    )
    expect(m.products[0]).toMatchObject({
      units: 0,
      revenue: "0",
      reasons: ["invalid_line"],
    })
  })
})

describe("feeShares", () => {
  const ln = (line_id: string, total: string): OrderLineInput => ({
    order_id: "order_1",
    line_id,
    product_id: "prod_1",
    variant_id: "variant_1",
    store_id: "sc_1",
    market: "nl",
    captured_at: "2026-10-01T10:00:00Z",
    quantity: 1,
    total,
    currency: "eur",
    vat_bp: "2100",
  })
  const c = (
    fee_bp: string | null,
    fee_fixed: string | null,
    entered: string | null = null
  ): LineCosts => ({
    costs: {
      unit_cost: "1",
      unit_cost_reason: null,
      unit_cost_label: "estimated",
      unit_shipping: "1",
      unit_shipping_label: "estimated",
      fee_bp,
      fee_fixed,
      fee_label: "estimated",
    },
    fee_share_entered: entered,
  })
  const facts = (order_total: string | null) => ({
    order_id: "order_1",
    captured_at: "2026-10-01T10:00:00Z",
    order_total,
    customer_paid_shipping: false,
    shipping_methods: [],
  })

  it("shares always add up to the order fee", () => {
    for (let i = 0; i < 200; i++) {
      const totals = Array.from({ length: 1 + (i % 5) }, (_, j) =>
        String((i * 7919 + j * 104729) % 50000)
      )
      const sum = totals.reduce((a, b) => a + Number(b), 0)
      const lines = totals.map((t, j) => ln(`l${j}`, t))
      const costs = new Map(lines.map((l) => [l.line_id, c("150", "25")]))
      const shares = feeShares(facts(String(sum + 495)), lines, costs)
      const fee = Math.ceil(((sum + 495) * 150) / 10000) + 25
      expect([...shares.values()].reduce((a, b) => a + Number(b), 0)).toBe(fee)
    }
  })
  it("uses the entries when every line has one", () => {
    const lines = [ln("a", "1000"), ln("b", "1000"), ln("c", "500")]
    const costs = new Map([
      ["a", c("0", "100", "100")],
      ["b", c("0", "20", "20")],
      ["c", c("0", "5", "5")],
    ])
    expect([...feeShares(facts("2500"), lines, costs).entries()]).toEqual([
      ["a", "100"],
      ["b", "20"],
      ["c", "5"],
    ])
  })
  it("splits the estimated order fee when no line has an entry", () => {
    const lines = [ln("a", "1000"), ln("b", "1000"), ln("c", "1000")]
    const costs = new Map(lines.map((l) => [l.line_id, c("150", "25")]))
    // ceil(3000 x 1.5 %) + 25 = 70, split 24/23/23.
    expect([...feeShares(facts("3000"), lines, costs).entries()]).toEqual([
      ["a", "24"],
      ["b", "23"],
      ["c", "23"],
    ])
  })
  it("leaves the other lines without a fee when only some have an entry", () => {
    const lines = [ln("a", "1000"), ln("b", "1000"), ln("c", "1000")]
    const costs = new Map([
      ["a", c("0", "100", "100")],
      ["b", c("150", "25")],
      ["c", c("150", "25")],
    ])
    expect([...feeShares(facts("3000"), lines, costs).entries()]).toEqual([
      ["a", "100"],
      ["b", null],
      ["c", null],
    ])
  })
  it("is null without a rule and invalid when a total is unreadable", () => {
    const lines = [ln("a", "1000")]
    expect(
      feeShares(facts("1000"), lines, new Map([["a", c(null, null)]])).get("a")
    ).toBeNull()
    expect(
      feeShares(facts(null), lines, new Map([["a", c("150", "25")]])).get("a")
    ).toBe(INVALID)
    expect(
      feeShares(undefined, lines, new Map([["a", c("150", "25")]])).get("a")
    ).toBe(INVALID)
    expect(
      feeShares(
        facts("1000"),
        [ln("a", INVALID)],
        new Map([["a", c("150", "25")]])
      ).get("a")
    ).toBe(INVALID)
  })
})

describe("buildMeasurement cart counts", () => {
  const ports = (enabled: boolean) => {
    const calls: string[] = []
    return {
      calls,
      ports: {
        getStore: async () => {
          calls.push("getStore")
          return {
            id: "store_1",
            sales_channel_id: "sc_1",
            measurement_cart_counts_enabled: enabled,
          }
        },
        carts: async (f: {
          product_ids?: string[]
          created_from: Date
          created_to: Date
        }) => {
          calls.push(
            `carts:${(f.product_ids ?? ["ALL"]).join(",")}:${f.created_from.toISOString()}:${f.created_to.toISOString()}`
          )
          return [
            {
              id: "cart_1",
              sales_channel_id: "sc_1",
              created_at: "2026-10-02T10:00:00.000Z",
              items: [{ product_id: "prod_1" }, { product_id: "prod_1" }],
            },
          ]
        },
        currentCarts: async () => [
          {
            id: "cart_1",
            sales_channel_id: "sc_1",
            created_at: "2026-10-02T10:00:00.000Z",
            items: [{ product_id: "prod_1" }],
          },
        ],
        orderAccess: async () => [{ cart_id: "cart_1" }],
      },
    }
  }

  it("leaves cart_counts out when not wired", async () => {
    const { source } = fakeSource({ checked: CHECKED })
    expect("cart_counts" in (await buildMeasurement(source, OCT, NOW))).toBe(
      false
    )
  })

  it("adds counts for the report's products over the report period", async () => {
    const { source } = fakeSource({ checked: CHECKED })
    const p = ports(true)
    const m = await buildMeasurement(source, OCT, NOW, {
      store: "store_1",
      ports: p.ports,
    })
    expect(m.cart_counts).toEqual({
      products: {
        prod_1: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 1,
          checkout_starts_label: "estimated",
        },
      },
    })
    expect(p.calls).toContain(
      "carts:ALL:2026-09-30T22:00:00.000Z:2026-10-31T23:00:00.000Z"
    )
  })

  it("says cart_counts_disabled and reads no cart with the switch off", async () => {
    const { source } = fakeSource({ checked: CHECKED })
    const p = ports(false)
    const m = await buildMeasurement(source, OCT, NOW, {
      store: "store_1",
      ports: p.ports,
    })
    expect(m.cart_counts).toEqual({ disabled: "cart_counts_disabled" })
    expect(p.calls).toEqual(["getStore"])
  })

  it("counts a carted product that has no order", async () => {
    const { source } = fakeSource({ checked: CHECKED })
    const p = ports(true)
    const base = p.ports.carts
    p.ports.carts = async (f) => [
      ...(await base(f)),
      {
        id: "cart_2",
        sales_channel_id: "sc_1",
        created_at: "2026-10-03T10:00:00.000Z",
        items: [{ product_id: "prod_unsold" }],
      },
    ]
    const m = await buildMeasurement(source, OCT, NOW, {
      store: "store_1",
      ports: p.ports,
    })
    expect((m.cart_counts as any).products.prod_unsold).toMatchObject({
      carts_with_product: 1,
      checkout_starts: 0,
    })
  })

  it("marks only the cart section unavailable when its read fails", async () => {
    const { source } = fakeSource({ checked: CHECKED })
    const p = ports(true)
    p.ports.carts = async () => {
      throw new Error("db down")
    }
    const m = await buildMeasurement(source, OCT, NOW, {
      store: "store_1",
      ports: p.ports,
    })
    expect(m.cart_counts).toEqual({ error: "cart_counts_unavailable" })
    expect(m.products).toHaveLength(1)
  })
})

describe("buildMeasurement: providers and chargebacks (AG-008-06, 4.7.1)", () => {
  it("names the counted providers with paid orders and captured money", async () => {
    const { source } = fakeSource({ checked: CHECKED })
    const m = await buildMeasurement(source, OCT, NOW)
    expect(m.payment_providers).toEqual({
      counted: [
        {
          provider_id: "pp_system_default",
          label: "medusa_system",
          paid_orders: 0,
          captured_minor: "0",
        },
        {
          provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
          label: "stripe_checkout",
          paid_orders: 1,
          captured_minor: "2499",
        },
      ].sort((a, b) => (a.provider_id < b.provider_id ? -1 : 1)),
      unknown: [],
      unreadable_capture_orders: 0,
    })
  })

  it("flags an unknown provider's order instead of skipping it silently", async () => {
    const foreign = order({
      id: "order_2",
      items: [{ ...order().items![0], id: "line_2" }],
      payment_collections: [
        {
          status: "completed",
          payments: [
            {
              provider_id: "pp_paypal_paypal",
              captured_at: "2026-10-02T10:00:00.000Z",
              amount: 24.99,
            },
          ],
        },
      ],
    })
    const { source } = fakeSource({
      checked: CHECKED,
      orders: [order(), foreign],
    })
    const m = await buildMeasurement(source, OCT, NOW)
    expect(m.payment_providers.unknown).toEqual([
      { provider_id: "pp_paypal_paypal", uncounted_orders: 1 },
    ])
    expect(m.products[0].paid_orders).toBe(1)
    expect(m.store_totals.revenue).toBe("2499")
    expect(m.store_totals.orders_gross_minor).toBe("2499")
  })

  it("adds the counted orders' chargebacks and reversals as a store line on the order-gross basis", async () => {
    const { source, calls } = fakeSource({
      checked: CHECKED,
      // Customer-paid shipping 3.00: the order's captured money is 27.99.
      orders: [
        order({
          shipping_total: 3,
          payment_collections: [
            {
              status: "completed",
              payments: [
                {
                  provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
                  captured_at: "2026-10-01T10:00:00.000Z",
                  amount: 27.99,
                },
              ],
            },
          ],
        }),
      ],
      ledger: [
        ledgerEntry({ id: "fent_cb", amount_minor: -2799 }),
        // A correction of the chargeback (net -2699).
        ledgerEntry({
          id: "fent_fix",
          kind: "correction",
          amount_minor: 100,
          corrects_entry_id: "fent_cb",
        }),
        ledgerEntry({
          id: "fent_rev",
          kind: "chargeback_reversal",
          amount_minor: 500,
        }),
        ledgerEntry({ id: "fent_pend", status: "pending", amount_minor: -1 }),
        // Recorded after the report time: not yet.
        ledgerEntry({
          id: "fent_late",
          amount_minor: -7,
          recorded_at: new Date("2026-12-06T00:00:00Z"),
        }),
        // Another store's order and an order outside the report.
        ledgerEntry({ id: "fent_x", store_id: "sc_2", amount_minor: -9 }),
        ledgerEntry({ id: "fent_y", order_id: "order_9", amount_minor: -9 }),
      ],
    })
    const m = await buildMeasurement(source, OCT, NOW)
    expect(calls).toContain("chargebackEntries:sc_1:order_1")
    expect(m.chargebacks).toEqual({
      source: "finance_ledger",
      currency: "eur",
      orders_with_chargebacks: 1,
      chargebacks_minor: "-2699",
      reversals_minor: "500",
      net_minor: "-2199",
      unconfirmed_entries: 1,
      other_currency_entries: 0,
    })
    expect(m.store_totals).toEqual({
      revenue: "2499",
      orders_gross_minor: "2799",
      chargebacks_net_minor: "-2199",
      orders_gross_after_chargebacks_minor: "600",
      shipping_revenue_excl_vat_minor: null,
      flags: [],
    })
  })

  it("flags chargebacks above the orders' gross, and is null when an amount is unreadable", async () => {
    const over = fakeSource({
      checked: CHECKED,
      ledger: [ledgerEntry({ amount_minor: -3000 })],
    })
    const m = await buildMeasurement(over.source, OCT, NOW)
    expect(m.store_totals).toMatchObject({
      orders_gross_minor: "2499",
      orders_gross_after_chargebacks_minor: "-501",
      flags: ["chargebacks_exceed_orders_gross"],
    })
    const odd = fakeSource({
      checked: CHECKED,
      orders: [
        order({
          payment_collections: [
            {
              status: "completed",
              payments: [
                {
                  provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
                  captured_at: "2026-10-01T10:00:00.000Z",
                  amount: "24.995",
                },
              ],
            },
          ],
        }),
      ],
    })
    const n = await buildMeasurement(odd.source, OCT, NOW)
    expect(n.store_totals.orders_gross_minor).toBeNull()
    expect(n.store_totals.orders_gross_after_chargebacks_minor).toBeNull()
    expect(n.payment_providers.counted.map((c) => c.captured_minor)).toContain(
      null
    )
  })

  it("reads no ledger without counted orders", async () => {
    const { source, calls } = fakeSource({ orders: [] })
    const m = await buildMeasurement(source, OCT, NOW)
    expect(calls.some((c) => c.startsWith("chargebackEntries"))).toBe(false)
    expect(m.chargebacks.net_minor).toBe("0")
    expect(m.store_totals.orders_gross_after_chargebacks_minor).toBe("0")
  })
})

describe("buildMeasurement: customer-paid shipping (order-contribution-v2, 4.7.2)", () => {
  /** € 24.99 line + € 4.95 shipping at 21 %, captured 29.94. */
  const shipped = (methods: RawOrder["shipping_methods"]) =>
    order({
      shipping_total: 4.95,
      ...(methods === undefined ? {} : { shipping_methods: methods }),
      payment_collections: [
        {
          status: "completed",
          payments: [
            {
              provider_id: STRIPE_CHECKOUT_PROVIDER_ID,
              captured_at: "2026-10-01T10:00:00Z",
              amount: 29.94,
            },
          ],
        },
      ],
    })
  const METHOD = { id: "osm_1", total: 4.95, tax_lines: [{ rate: 21 }] }
  // fee ceil(1.5 % of 29.94) + 0.25 = 0.70; shipping 495 / 1.21 = 409.
  const V1 = Number(
    contribution({
      gross_price: 2499n,
      vat_bp: 2100n,
      net_cost: 800n,
      shipping_cost: 395n,
      fee_bp: 0n,
      fee_fixed: 70n,
    }).contribution
  )

  it("counts shipping without VAT as income and keeps supplier shipping deducted", async () => {
    const m = await buildMeasurement(
      fakeSource({ checked: CHECKED, orders: [shipped([METHOD])] }).source,
      OCT,
      NOW
    )
    expect(m.products[0].reasons).toEqual([])
    expect(m.products[0].contribution_total).toBe(String(V1 + 409))
    expect(m.products[0].revenue).toBe("2499")
    expect(m.store_totals.shipping_revenue_excl_vat_minor).toBe("409")
  })

  it("takes the shipping refund (keyed by the method) off the income", async () => {
    const m = await buildMeasurement(
      fakeSource({
        checked: CHECKED,
        orders: [shipped([METHOD])],
        entries: [
          entry({
            id: "ment_s",
            order_line_id: "osm_1",
            value: "409",
            entered_at: new Date("2026-11-02T00:00:00Z"),
          }),
        ],
      }).source,
      OCT,
      NOW
    )
    expect(m.products[0].contribution_total).toBe(String(V1))
    expect(m.store_totals.shipping_revenue_excl_vat_minor).toBe("0")
  })

  it("a refund entered after the report time does not count yet", async () => {
    const m = await buildMeasurement(
      fakeSource({
        checked: CHECKED,
        orders: [shipped([METHOD])],
        entries: [
          entry({
            id: "ment_s",
            order_line_id: "osm_1",
            value: "409",
            entered_at: new Date("2026-12-06T00:00:00Z"),
          }),
        ],
      }).source,
      OCT,
      NOW
    )
    expect(m.store_totals.shipping_revenue_excl_vat_minor).toBe("409")
  })

  it("unreadable shipping methods keep the line incomplete (never overstated)", async () => {
    for (const methods of [
      undefined,
      [{ id: "osm_1", total: 4.95 }],
      [{ ...METHOD, total: 3.95 }],
      [{ ...METHOD, tax_lines: [{ rate: -1 }] }],
    ] as RawOrder["shipping_methods"][]) {
      const m = await buildMeasurement(
        fakeSource({ checked: CHECKED, orders: [shipped(methods)] }).source,
        OCT,
        NOW
      )
      expect(m.products[0].reasons).toEqual(["customer_paid_shipping"])
      expect(m.products[0].contribution_total).toBeNull()
      expect(m.store_totals.shipping_revenue_excl_vat_minor).toBeNull()
    }
  })

  it("a refund above the method's income makes the order unreadable", async () => {
    const m = await buildMeasurement(
      fakeSource({
        checked: CHECKED,
        orders: [shipped([METHOD])],
        entries: [
          entry({ id: "ment_s", order_line_id: "osm_1", value: "410" }),
        ],
      }).source,
      OCT,
      NOW
    )
    expect(m.products[0].reasons).toEqual(["customer_paid_shipping"])
  })

  it("splits shipping over the lines by value; shares add up to the income", () => {
    const lines = [
      { line_id: "a", total: "1000" },
      { line_id: "b", total: "3000" },
    ] as OrderLineInput[]
    const s = shippingShares(409n, lines)
    expect([...s.values()]).toEqual(["102", "307"])
    expect(shippingShares(null, lines).get("a")).toBeNull()
    expect(orderShippingNet(undefined, new Map())).toBeNull()
  })
})
