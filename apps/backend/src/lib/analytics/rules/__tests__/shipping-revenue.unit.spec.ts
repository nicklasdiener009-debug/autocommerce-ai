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
