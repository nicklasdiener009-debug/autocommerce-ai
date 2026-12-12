import fc from "fast-check"
import { shippingNetRevenue, splitShippingRevenue } from ".."

describe("shippingNetRevenue (order-contribution-v2, 4.7.2)", () => {
  it("is each method's total without VAT (half up), less its refund", () => {
    const m = [
      { method_id: "a", total: "495", vat_bp: "2100" },
      { method_id: "b", total: "595", vat_bp: "1900" },
      { method_id: "c", total: "300", vat_bp: "0" },
    ]
    // 495/1.21 = 409.09 -> 409; 595/1.19 = 500; 300 at 0 %.
    expect(shippingNetRevenue(m, new Map())).toBe(1209n)
    expect(shippingNetRevenue(m, new Map([["b", "500"]]))).toBe(709n)
    expect(shippingNetRevenue([], new Map())).toBe(0n)
  })

  it("refuses a refund above the income and malformed amounts", () => {
    const m = [{ method_id: "a", total: "495", vat_bp: "2100" }]
    expect(() => shippingNetRevenue(m, new Map([["a", "410"]]))).toThrow()
    expect(() =>
      shippingNetRevenue([{ ...m[0], total: "-1" }], new Map())
    ).toThrow()
    expect(() => shippingNetRevenue(m, new Map([["a", "1.5"]]))).toThrow()
  })
})

describe("shipping with mixed VAT rates (B105-09)", () => {
  it("nets each method at its own charged rate, not the lines' rates", () => {
    // NL order: lines at 21 % and 9 %, shipping charged at 21 % (4.95).
    const nl = [{ method_id: "m", total: "495", vat_bp: "2100" }]
    const net = shippingNetRevenue(nl, new Map())
    expect(net).toBe(409n) // 495 / 1.21 = 409.09
    // Split by line value only: the 9 % line's share does not change with
    // its rate. 2000 at 21 % and 2000 at 9 % share equally.
    expect(splitShippingRevenue(net, ["2000", "2000"])).toEqual(["205", "204"])
  })

  it("two methods at 21 % and 9 % with refunds per method", () => {
    const m = [
      { method_id: "a", total: "495", vat_bp: "2100" },
      { method_id: "b", total: "300", vat_bp: "900" },
    ]
    // 409 + 300 / 1.09 = 275.23 -> 275
    expect(shippingNetRevenue(m, new Map())).toBe(684n)
    // refunds without VAT as the refund route writes them (206 / 139)
    expect(
      shippingNetRevenue(
        m,
        new Map([
          ["a", "206"],
          ["b", "139"],
        ])
      )
    ).toBe(339n)
    // a full refund of each method nets to exactly 0
    expect(
      shippingNetRevenue(
        m,
        new Map([
          ["a", "409"],
          ["b", "275"],
        ])
      )
    ).toBe(0n)
  })

  it("DE 5.95 at 19 % is 5.00 net, NL 4.95 at 21 % is 4.09 net", () => {
    const de = [{ method_id: "d", total: "595", vat_bp: "1900" }]
    const nl = [{ method_id: "n", total: "495", vat_bp: "2100" }]
    expect(shippingNetRevenue(de, new Map())).toBe(500n)
    expect(shippingNetRevenue(nl, new Map())).toBe(409n)
    // free shipping (0.00) nets to 0 at any rate
    expect(
      shippingNetRevenue(
        [{ method_id: "f", total: "0", vat_bp: "2100" }],
        new Map()
      )
    ).toBe(0n)
  })
})

describe("splitShippingRevenue", () => {
  it("splits by line value, leftover cents to the largest remainders", () => {
    expect(splitShippingRevenue(409n, ["1000", "3000"])).toEqual(["102", "307"])
    expect(splitShippingRevenue(5n, ["0", "0"])).toEqual(["3", "2"])
    expect(() => splitShippingRevenue(1n, [])).toThrow()
    expect(() => splitShippingRevenue(-1n, ["1"])).toThrow()
  })

  it("shares always add up to the income and never go negative", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 9n }),
        fc.array(fc.bigInt({ min: 0n, max: 10n ** 9n }), {
          minLength: 1,
          maxLength: 8,
        }),
        (net, totals) => {
          const s = splitShippingRevenue(net, totals.map(String)).map(BigInt)
          return (
            s.reduce((a, b) => a + b, 0n) === net && s.every((x) => x >= 0n)
          )
        }
      )
    )
  })
})
