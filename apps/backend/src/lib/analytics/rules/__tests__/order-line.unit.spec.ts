import fc from "fast-check"
import { contribution } from "../../../validation/commercial"
import { MISSING_REASONS, type MissingReason } from "../../types"
import { orderLineContribution, sortReasons, splitOrderFee } from ".."
import { costs, DONE, line, NO_REFUND } from "./fixtures"

describe("orderLineContribution", () => {
  it("works out one complete line", () => {
    // net = round_half_up(2499 * 10000 / 12100) = 2065; fee share 63
    // 2065 - 800 - 395 - 63 = 807
    const r = orderLineContribution(line(), costs(), "63", NO_REFUND, DONE)
    expect(r).toEqual({
      line_id: "line_1",
      product_id: "prod_1",
      quantity: 1,
      revenue: "2499",
      fee_share: "63",
      refunds: "0",
      contribution: "807",
      label: "estimated",
      reasons: [],
    })
  })

  it("multiplies cost and shipping by quantity but charges the fee share once", () => {
    // gross 4998 -> net 4131; 4131 - 1600 - 790 - 100 = 1641
    const r = orderLineContribution(
      line({ quantity: 2, total: "4998" }),
      costs(),
      "100",
      NO_REFUND,
      DONE
    )
    expect(r.contribution).toBe("1641")
  })

  it("is actual only when cost, shipping and fee are all actual", () => {
    const all = {
      unit_cost_label: "actual",
      unit_shipping_label: "actual",
      fee_label: "actual",
    } as const
    expect(
      orderLineContribution(line(), costs(all), "63", NO_REFUND, DONE).label
    ).toBe("actual")
    for (const key of Object.keys(all) as (keyof typeof all)[]) {
      const r = orderLineContribution(
        line(),
        costs({ ...all, [key]: "estimated" }),
        "63",
        NO_REFUND,
        DONE
      )
      expect(r.label).toBe("estimated")
      expect(r.contribution).toBe("807")
    }
  })

  it("stays incomplete with actual labels when an input is missing", () => {
    const r = orderLineContribution(
      line(),
      costs({
        unit_cost_label: "actual",
        unit_shipping_label: "actual",
        fee_label: "actual",
      }),
      null,
      NO_REFUND,
      DONE
    )
    expect(r.label).toBe("incomplete")
  })

  it("can be negative and labels an invoice cost with assumed shipping estimated", () => {
    const r = orderLineContribution(
      line({ total: "500" }),
      costs({ unit_cost_label: "actual" }),
      "10",
      NO_REFUND,
      DONE
    )
    // net 413 - 800 - 395 - 10 = -792
    expect(r.contribution).toBe("-792")
    expect(r.label).toBe("estimated")
  })

  it("lowers the contribution by exactly the refund", () => {
    const r = orderLineContribution(
      line(),
      costs(),
      "63",
      {
        status: "checked",
        amount_excl_vat: "500",
      },
      DONE
    )
    expect(r.contribution).toBe("307")
    expect(r.refunds).toBe("500")
  })

  it("treats unknown refunds as incomplete, never 0", () => {
    const r = orderLineContribution(
      line(),
      costs(),
      "63",
      {
        status: "unknown",
      },
      DONE
    )
    expect(r.contribution).toBeNull()
    expect(r.refunds).toBeNull()
    expect(r.label).toBe("incomplete")
    expect(r.reasons).toEqual(["refunds_not_checked"])
  })

  it("works out a fully discounted line with a net price of 0", () => {
    const r = orderLineContribution(
      line({ total: "0" }),
      costs(),
      "0",
      NO_REFUND,
      DONE
    )
    expect(r.contribution).toBe("-1195")
    expect(r.revenue).toBe("0")
  })

  it("works out a line whose net price rounds to 0", () => {
    // round_half_up(1 * 10000 / 40000) = 0
    const r = orderLineContribution(
      line({ total: "1", vat_bp: "30000" }),
      costs(),
      "1",
      NO_REFUND,
      DONE
    )
    expect(r.contribution).toBe("-1196")
  })

  const cases: [
    MissingReason,
    () => ReturnType<typeof orderLineContribution>,
  ][] = [
    [
      "refunds_not_checked",
      () =>
        orderLineContribution(
          line(),
          costs(),
          "63",
          { status: "unknown" },
          DONE
        ),
    ],
    [
      "supplier_cost_missing",
      () =>
        orderLineContribution(
          line(),
          costs({ unit_cost: null }),
          "63",
          NO_REFUND,
          DONE
        ),
    ],
    [
      "cost_includes_vat",
      () =>
        orderLineContribution(
          line(),
          costs({ unit_cost: null, unit_cost_reason: "cost_includes_vat" }),
          "63",
          NO_REFUND,
          DONE
        ),
    ],
    [
      "cost_not_eur",
      () =>
        orderLineContribution(
          line(),
          costs({ unit_cost: null, unit_cost_reason: "cost_not_eur" }),
          "63",
          NO_REFUND,
          DONE
        ),
    ],
    [
      "shipping_cost_missing",
      () =>
        orderLineContribution(
          line(),
          costs({ unit_shipping: null }),
          "63",
          NO_REFUND,
          DONE
        ),
    ],
    [
      "payment_fee_missing",
      () => orderLineContribution(line(), costs(), null, NO_REFUND, DONE),
    ],
    [
      "tax_rate_missing",
      () =>
        orderLineContribution(
          line({ vat_bp: null }),
          costs(),
          "63",
          NO_REFUND,
          DONE
        ),
    ],
    [
      "invalid_line",
      () =>
        orderLineContribution(
          line({ quantity: 0 }),
          costs(),
          "63",
          NO_REFUND,
          DONE
        ),
    ],
    [
      "customer_paid_shipping",
      () =>
        orderLineContribution(line(), costs(), "63", NO_REFUND, {
          settled: true,
          customer_paid_shipping: true,
        }),
    ],
  ]

  it("has one case for every missing reason", () => {
    expect(cases.map(([r]) => r).sort()).toEqual([...MISSING_REASONS].sort())
  })

  it.each(cases)(
    "%s gives null with its own reason, never 0",
    (reason, run) => {
      const r = run()
      expect(r.contribution).toBeNull()
      expect(r.contribution).not.toBe("0")
      expect(r.reasons).toEqual([reason])
      expect(r.label).toBe("incomplete")
      expect(r.revenue).toBe("2499")
    }
  )

  it("reports a cost reason even when a cost value was also passed", () => {
    const r = orderLineContribution(
      line(),
      costs({ unit_cost_reason: "cost_not_eur" }),
      "63",
      NO_REFUND,
      DONE
    )
    expect(r.contribution).toBeNull()
    expect(r.reasons).toEqual(["cost_not_eur"])
  })

  it("treats a missing fee rule as missing even with a fee share", () => {
    for (const over of [{ fee_bp: null }, { fee_fixed: null }]) {
      const r = orderLineContribution(
        line(),
        costs(over),
        "63",
        NO_REFUND,
        DONE
      )
      expect(r.reasons).toEqual(["payment_fee_missing"])
    }
  })

  it("lists every reason once, in contract order", () => {
    const r = orderLineContribution(
      line({ vat_bp: null }),
      costs({ unit_cost: null, unit_shipping: null, fee_bp: null }),
      null,
      { status: "unknown" },
      { settled: true, customer_paid_shipping: true }
    )
    expect(r.reasons).toEqual([
      "refunds_not_checked",
      "supplier_cost_missing",
      "shipping_cost_missing",
      "payment_fee_missing",
      "tax_rate_missing",
      "customer_paid_shipping",
    ])
    expect(r.fee_share).toBeNull()
    expect(
      sortReasons([
        "tax_rate_missing",
        "refunds_not_checked",
        "tax_rate_missing",
      ])
    ).toEqual(["refunds_not_checked", "tax_rate_missing"])
  })

  it.each([
    ["quantity 0", line({ quantity: 0 }), costs(), "0", NO_REFUND, /quantity/],
    [
      "quantity 1.5",
      line({ quantity: 1.5 }),
      costs(),
      "0",
      NO_REFUND,
      /quantity/,
    ],
    ["negative total", line({ total: "-1" }), costs(), "0", NO_REFUND, /total/],
    ["float total", line({ total: "24.99" }), costs(), "0", NO_REFUND, /total/],
    ["bad vat", line({ vat_bp: "x" }), costs(), "0", NO_REFUND, /vat_bp/],
    [
      "bad cost",
      line(),
      costs({ unit_cost: "-5" }),
      "0",
      NO_REFUND,
      /unit_cost/,
    ],
    [
      "bad shipping",
      line(),
      costs({ unit_shipping: "1e3" }),
      "0",
      NO_REFUND,
      /unit_shipping/,
    ],
    ["bad fee", line(), costs(), "-1", NO_REFUND, /fee_share/],
    [
      "bad refund",
      line(),
      costs(),
      "0",
      { status: "checked", amount_excl_vat: "-1" } as const,
      /amount_excl_vat/,
    ],
    [
      "NaN quantity",
      line({ quantity: Number.NaN }),
      costs(),
      "0",
      NO_REFUND,
      /quantity/,
    ],
  ])(
    "marks %s as invalid_line without throwing",
    (_name, l, c, fee, refund, _field) => {
      const r = orderLineContribution(l, c, fee, refund, DONE)
      expect(r.contribution).toBeNull()
      expect(r.reasons).toEqual(["invalid_line"])
      expect(r.label).toBe("incomplete")
    }
  )

  it("keeps a valid total as revenue on an invalid line, never a bad one", () => {
    const bad_qty = orderLineContribution(
      line({ quantity: 0 }),
      costs(),
      "63",
      NO_REFUND,
      DONE
    )
    expect(bad_qty.revenue).toBe("2499")
    expect(bad_qty.fee_share).toBe("63")
    const bad_total = orderLineContribution(
      line({ total: "-1" }),
      costs(),
      "63",
      NO_REFUND,
      DONE
    )
    expect(bad_total.revenue).toBe("0")
    const bad_refund = orderLineContribution(
      line(),
      costs(),
      "63",
      { status: "checked", amount_excl_vat: "x" },
      DONE
    )
    expect(bad_refund.refunds).toBeNull()
    expect(bad_refund.reasons).toEqual(["invalid_line"])
  })

  it("adds invalid_line next to other reasons", () => {
    const r = orderLineContribution(
      line({ quantity: 0, vat_bp: null }),
      costs(),
      "63",
      { status: "unknown" },
      DONE
    )
    expect(r.reasons).toEqual([
      "refunds_not_checked",
      "tax_rate_missing",
      "invalid_line",
    ])
  })

  it("labels a complete line of an unsettled order delayed", () => {
    const r = orderLineContribution(line(), costs(), "63", NO_REFUND, {
      settled: false,
    })
    expect(r.label).toBe("delayed")
    expect(r.contribution).toBe("807")
  })

  it("keeps incomplete ahead of delayed on an unsettled order", () => {
    const r = orderLineContribution(line(), costs(), null, NO_REFUND, {
      settled: false,
    })
    expect(r.label).toBe("incomplete")
  })

  const money = fc.bigInt({ min: 0n, max: 10n ** 8n })
  const price = fc.bigInt({ min: 1n, max: 10n ** 8n })
  const args = fc.record({
    gross: price,
    vat: fc.constantFrom(2100n, 1900n, 0n),
    cost: money,
    shipping: money,
    fee_bp: fc.bigInt({ min: 0n, max: 10000n }),
    fee_fixed: fc.bigInt({ min: 0n, max: 10n ** 5n }),
  })

  it("equals contribution-v1 for one line, one unit and no refund (property)", () => {
    fc.assert(
      fc.property(args, (a) => {
        const [share] = splitOrderFee(
          String(a.gross),
          String(a.fee_bp),
          String(a.fee_fixed),
          [String(a.gross)]
        )
        const r = orderLineContribution(
          line({ total: String(a.gross), vat_bp: String(a.vat) }),
          costs({
            unit_cost: String(a.cost),
            unit_shipping: String(a.shipping),
            fee_bp: String(a.fee_bp),
            fee_fixed: String(a.fee_fixed),
          }),
          share,
          NO_REFUND,
          DONE
        )
        const expected = contribution({
          gross_price: a.gross,
          vat_bp: a.vat,
          net_cost: a.cost,
          shipping_cost: a.shipping,
          fee_bp: a.fee_bp,
          fee_fixed: a.fee_fixed,
        })
        expect(r.contribution).toBe(expected.contribution)
        expect(r.fee_share).toBe(expected.payment_fee)
      })
    )
  })

  it("lowers the contribution by exactly the refund (property)", () => {
    fc.assert(
      fc.property(args, money, (a, refund) => {
        const run = (amount_excl_vat: string) =>
          orderLineContribution(
            line({ total: String(a.gross), vat_bp: String(a.vat) }),
            costs({
              unit_cost: String(a.cost),
              unit_shipping: String(a.shipping),
            }),
            String(a.fee_fixed),
            { status: "checked", amount_excl_vat },
            DONE
          ).contribution as string
        expect(BigInt(run("0")) - BigInt(run(String(refund)))).toBe(refund)
      })
    )
  })
})

describe("orderLineContribution: shipping share (order-contribution-v2)", () => {
  it("adds the shipping share and reports it; no customer_paid_shipping reason", () => {
    const v1 = orderLineContribution(line(), costs(), "63", NO_REFUND, DONE)
    const r = orderLineContribution(line(), costs(), "63", NO_REFUND, {
      settled: true,
      customer_paid_shipping: true,
      shipping_share: "409",
    })
    expect(r.reasons).toEqual([])
    expect(r.shipping_revenue).toBe("409")
    expect(r.contribution).toBe(String(Number(v1.contribution) + 409))
  })

  it("an unreadable share keeps customer_paid_shipping; a malformed one is invalid", () => {
    const opts = { settled: true, customer_paid_shipping: true }
    const n = orderLineContribution(line(), costs(), "63", NO_REFUND, {
      ...opts,
      shipping_share: null,
    })
    expect(n.reasons).toEqual(["customer_paid_shipping"])
    expect(n.contribution).toBeNull()
    expect(n.shipping_revenue).toBeNull()
    const bad = orderLineContribution(line(), costs(), "63", NO_REFUND, {
      ...opts,
      shipping_share: "-5",
    })
    expect(bad.reasons).toContain("invalid_line")
  })

  it("without the option it is v1: no shipping_revenue field", () => {
    const r = orderLineContribution(line(), costs(), "63", NO_REFUND, DONE)
    expect("shipping_revenue" in r).toBe(false)
  })
})
