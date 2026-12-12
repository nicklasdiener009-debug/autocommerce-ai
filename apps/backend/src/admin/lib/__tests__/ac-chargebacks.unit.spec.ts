import {
  chargebackFlags,
  euroToMinor,
  minorNumber,
  newRefundKey,
  normalizeRefundSplit,
  normalizeReport,
  previousRefundMinor,
} from "../ac-chargebacks"

const body = {
  chargebacks: {
    source: "finance_ledger",
    currency: "eur",
    orders_with_chargebacks: 2,
    chargebacks_minor: "-3000",
    reversals_minor: "1000",
    net_minor: "-2000",
    unconfirmed_entries: 1,
    other_currency_entries: 0,
  },
  store_totals: {
    revenue: "50000",
    chargebacks_net_minor: "-2000",
    revenue_after_chargebacks: "48000",
  },
  payment_providers: {
    counted: [
      {
        provider_id: "pp_stripe_checkout",
        label: "stripe_checkout",
        paid_orders: 4,
      },
    ],
    unknown: [{ provider_id: "pp_paypal_x", uncounted_orders: 3 }],
  },
}

describe("euroToMinor", () => {
  it.each([
    ["2.50", "250"],
    ["2,5", "250"],
    ["12", "1200"],
    ["0.07", "7"],
    ["007.10", "710"],
    [" 1.00 ", "100"],
  ])("%s -> %s", (i, o) => expect(euroToMinor(i)).toBe(o))
  it.each([
    "",
    "0",
    "0.00",
    "-1",
    "1.234",
    "1e3",
    "abc",
    "12345678901",
    "1,000.50",
  ])("refuses %j", (i) => expect(euroToMinor(i)).toBeNull())
})

describe("minorNumber", () => {
  it("reads integer strings and numbers", () => {
    expect(minorNumber("-3000")).toBe(-3000)
    expect(minorNumber(5)).toBe(5)
    expect(minorNumber("1.5")).toBeNull()
    expect(minorNumber("99999999999999999999")).toBeNull()
    expect(minorNumber(undefined)).toBeNull()
  })
})

describe("normalizeReport", () => {
  it("maps a stored report", () => {
    const v = normalizeReport({
      report: { id: "r1", rule_version: "m1", body },
    })
    expect(v?.id).toBe("r1")
    expect(v?.chargebacks?.net_minor).toBe("-2000")
    expect(v?.store_totals?.revenue_after_chargebacks).toBe("48000")
    expect(v?.counted).toHaveLength(1)
    expect(v?.uncounted).toEqual([
      { provider_id: "pp_paypal_x", uncounted_orders: 3 },
    ])
  })
  it("never invents a chargebacks line", () => {
    const v = normalizeReport({
      report: { id: "r1", body: { ...body, chargebacks: { net_minor: "x" } } },
    })
    expect(v?.chargebacks).toBeNull()
  })
  it("is undefined for anything else", () => {
    expect(normalizeReport(null)).toBeUndefined()
    expect(normalizeReport({ report: { id: 1, body } })).toBeUndefined()
    expect(normalizeReport({ report: { id: "r" } })).toBeUndefined()
  })
})

describe("chargebackFlags", () => {
  it("keeps only chargeback and refund related codes", () => {
    const d = [
      { id: "1", code: "chargebacks_exceed_captures" },
      { id: "2", code: "amount_mismatch" },
      { id: "3", code: "chargeback_reversal_unmatched" },
      { id: "4", code: "customer_currency_mismatch" },
    ]
    expect(chargebackFlags(d).map((x) => x.id)).toEqual(["1", "3", "4"])
  })
})

describe("normalizeRefundSplit", () => {
  it("reads the server's split", () => {
    const v = normalizeRefundSplit({
      rule: "refund-split-v1",
      gross_refund_minor: "250",
      lines: [
        {
          line_id: "a",
          gross_minor: "62",
          excl_vat_minor: "51",
          vat_minor: "11",
        },
        {
          line_id: "b",
          gross_minor: "188",
          excl_vat_minor: "156",
          vat_minor: "32",
        },
      ],
      entries: [],
    })
    expect(v?.lines.map((l) => l.excl_vat_minor)).toEqual(["51", "156"])
    expect(v?.replayed).toBe(false)
    expect(
      normalizeRefundSplit({
        rule: "r",
        gross_refund_minor: "1",
        replayed: true,
      })?.replayed
    ).toBe(true)
    expect(normalizeRefundSplit({})).toBeUndefined()
  })
})

describe("refund attempt inputs", () => {
  const KEY = /^[A-Za-z0-9_:.-]{8,128}$/
  it("makes a fresh, route-valid idempotency key per attempt", () => {
    const a = newRefundKey()
    const b = newRefundKey()
    expect(a).toMatch(KEY)
    expect(b).toMatch(KEY)
    expect(a).not.toBe(b)
    expect(newRefundKey(() => "a b/c{d}e")).toBe("refund:abcde")
    expect(newRefundKey(() => "x".repeat(300))).toHaveLength(128)
  })
  it("reads the refund so far: empty or zero is none", () => {
    expect(["", " ", "0", "0,00", "0.0"].map(previousRefundMinor)).toEqual([
      "0",
      "0",
      "0",
      "0",
      "0",
    ])
    expect(previousRefundMinor("2,50")).toBe("250")
    expect(previousRefundMinor("-1")).toBeNull()
    expect(previousRefundMinor("1.005")).toBeNull()
  })
})
