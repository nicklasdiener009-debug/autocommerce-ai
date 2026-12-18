import {
  chargebackFlags,
  euroToMinor,
  euroToMinorOrZero,
  minorNumber,
  newRefundKey,
  normalizeRefundSplit,
  normalizeReport,
  REFUND_ERROR_CODES,
  refundErrorKey,
} from "../ac-chargebacks"
import en from "../../i18n/json/en.json"
import de from "../../i18n/json/de.json"
import nl from "../../i18n/json/nl.json"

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
    orders_gross_minor: "52000",
    chargebacks_net_minor: "-2000",
    orders_gross_after_chargebacks_minor: "50000",
    flags: [],
  },
  payment_providers: {
    counted: [
      {
        provider_id: "pp_stripe_checkout",
        label: "stripe_checkout",
        paid_orders: 4,
        captured_minor: "52000",
      },
    ],
    unknown: [{ provider_id: "pp_paypal_x", uncounted_orders: 3 }],
    unreadable_capture_orders: 1,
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
    expect(v?.store_totals).toEqual({
      revenue: "50000",
      orders_gross_minor: "52000",
      chargebacks_net_minor: "-2000",
      orders_gross_after_chargebacks_minor: "50000",
      flags: [],
    })
    expect(v?.counted).toEqual([
      {
        provider_id: "pp_stripe_checkout",
        label: "stripe_checkout",
        paid_orders: 4,
        captured_minor: "52000",
      },
    ])
    expect(v?.unreadable_capture_orders).toBe(1)
    expect(v?.uncounted).toEqual([
      { provider_id: "pp_paypal_x", uncounted_orders: 3 },
    ])
  })
  it("keeps null order-gross amounts and the negative flag", () => {
    const v = normalizeReport({
      report: {
        id: "r1",
        body: {
          ...body,
          store_totals: {
            ...body.store_totals,
            orders_gross_minor: null,
            orders_gross_after_chargebacks_minor: null,
            flags: ["chargebacks_exceed_orders_gross", 7],
          },
        },
      },
    })
    expect(v?.store_totals).toMatchObject({
      orders_gross_minor: null,
      orders_gross_after_chargebacks_minor: null,
      flags: ["chargebacks_exceed_orders_gross"],
    })
    // The old field set is not read as the new one.
    const old = normalizeReport({
      report: {
        id: "r1",
        body: {
          ...body,
          store_totals: {
            revenue: "1",
            chargebacks_net_minor: "0",
            orders_gross_minor: "x",
          },
        },
      },
    })
    expect(old?.store_totals).toBeNull()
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
    expect(normalizeRefundSplit({})).toBeUndefined()
  })
  it("reads a replay: no lines, the stored total", () => {
    expect(
      normalizeRefundSplit({
        rule: "refund-split-v1",
        replayed: true,
        refund: { gross_refund_minor: "250" },
      })
    ).toEqual({
      rule: "refund-split-v1",
      replayed: true,
      gross_refund_minor: "250",
      lines: [],
    })
  })
})

describe("refund form helpers", () => {
  it("euroToMinorOrZero allows 0 for the previous total", () => {
    expect(euroToMinorOrZero("0")).toBe("0")
    expect(euroToMinorOrZero("0,00")).toBe("0")
    expect(euroToMinorOrZero("2.50")).toBe("250")
    expect(euroToMinorOrZero("-1")).toBeNull()
  })
  it("newRefundKey fits the route's key rule and differs per submit", () => {
    const rule = /^[A-Za-z0-9_:.-]{8,128}$/
    const a = newRefundKey()
    const b = newRefundKey()
    expect(a).toMatch(rule)
    expect(a).not.toBe(b)
    expect(newRefundKey(() => "x y/z")).toBe("refund:xyz")
  })
  it("maps every refund 409/400/404 code to a message in every language", () => {
    for (const code of REFUND_ERROR_CODES) {
      expect(refundErrorKey(code)).toBe(`acControl.chargebacks.errors.${code}`)
      for (const dict of [en, de, nl] as any[])
        expect(typeof dict.acControl.chargebacks.errors[code]).toBe("string")
    }
    expect(refundErrorKey("something_else")).toBeUndefined()
    expect(refundErrorKey(undefined)).toBeUndefined()
  })
})
