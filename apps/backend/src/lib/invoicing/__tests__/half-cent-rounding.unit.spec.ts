import { divHalfUp, rateToBp, toMinor, toQuantity } from "../calc"
import { returnedByRate } from "../document"
import { orderFactsOf } from "../issue"

/**
 * B144-01: no binary-float rounding of money or rates in invoicing. Ties are
 * decided on the decimal digits, half up and away from zero, the same rule
 * as checkout's toCents (stripe-checkout/money.ts).
 */
describe("toMinor half-cent cases", () => {
  it.each([
    [1.005, 101],
    ["1.005", 101],
    [2.675, 268],
    ["2.675", 268],
    [1.015, 102],
    [0.005, 1],
    [1.0049, 100],
    [-1.005, -101],
    [-2.675, -268],
    ["-0.005", -1],
    [10.235, 1024],
  ])("%p -> %p", (major, minor) => {
    expect(toMinor(major)).toBe(minor)
  })
})

describe("rateToBp", () => {
  it.each([
    [21, 2100],
    ["19", 1900],
    [5.5, 550],
    [8.1, 810],
    [1.005, 101],
    ["2.675", 268],
    [0, 0],
    [100, 10000],
  ])("%p %% -> %p bp", (pct, bp) => {
    expect(rateToBp(pct)).toBe(bp)
  })
  it("rejects negative, over 100 and non-numbers", () => {
    for (const v of [-0.01, 100.01, "x", null, undefined, NaN])
      expect(() => rateToBp(v)).toThrow(/invalid VAT rate/)
  })
})

describe("divHalfUp (integer division, half up away from zero)", () => {
  it.each([
    [1001, 2, 501],
    [1003, 2, 502],
    [-1001, 2, -501],
    [-1003, 2, -502],
    [1000, 3, 333],
    [2000, 3, 667],
    [-2000, 3, -667],
    [5, 10, 1],
    [4, 10, 0],
    [-5, 10, -1],
    [0, 7, 0],
  ])("%p / %p -> %p", (a, b, q) => {
    expect(divHalfUp(a, b)).toBe(q)
  })
  it("rejects non-integers and non-positive divisors", () => {
    expect(() => divHalfUp(1.5, 2)).toThrow()
    expect(() => divHalfUp(1, 0)).toThrow()
    expect(() => divHalfUp(1, -2)).toThrow()
  })
})

describe("toQuantity", () => {
  it.each([
    [2, 2],
    ["3", 3],
    [{ value: "4" }, 4],
    [{ numeric: 5 }, 5],
  ])("%p -> %p", (v, q) => {
    expect(toQuantity(v)).toBe(q)
  })
  it("rejects zero, negatives, fractions and junk instead of guessing 1", () => {
    for (const v of [0, -1, 1.5, "2.5", "x", null, undefined, {}])
      expect(() => toQuantity(v)).toThrow(/invalid quantity/)
  })
})

describe("orderFactsOf and returnedByRate use exact integer rules", () => {
  const order = (items: unknown[], total: string) => ({
    id: "o1",
    total,
    display_id: 1,
    currency_code: "eur",
    created_at: "2026-12-01T00:00:00Z",
    items,
    shipping_methods: [],
  })
  const line = (extra: Record<string, unknown>) => ({
    id: "l1",
    title: "Lamp",
    tax_lines: [{ rate: 21 }],
    ...extra,
  })

  it("unit gross of a half-cent tie rounds half up", () => {
    const f = orderFactsOf(
      order([line({ quantity: 2, total: "10.01" })], "10.01")
    )
    expect(f.items[0]).toMatchObject({
      gross_minor: 1001,
      quantity: 2,
      unit_gross_minor: 501,
    })
  })

  it("a Medusa BigNumber quantity is read, not replaced by 1", () => {
    const f = orderFactsOf(
      order([line({ quantity: { value: "3" }, total: "30.00" })], "30.00")
    )
    expect(f.items[0]).toMatchObject({ quantity: 3, unit_gross_minor: 1000 })
  })

  it("returned share of a line: half-cent ties up, sign kept", () => {
    const doc = {
      lines: [
        {
          kind: "item",
          order_line_id: "a",
          quantity: 2,
          gross_minor: 1001,
          rate_bp: 2100,
        },
        {
          kind: "item",
          order_line_id: "b",
          quantity: 2,
          gross_minor: -1001,
          rate_bp: 900,
        },
        {
          kind: "item",
          order_line_id: "c",
          quantity: 3,
          gross_minor: 1000,
          rate_bp: 2100,
        },
      ],
    } as never
    expect(
      returnedByRate(doc, [
        { order_line_id: "a", quantity: 1 },
        { order_line_id: "b", quantity: 1 },
        { order_line_id: "c", quantity: 2 },
        { order_line_id: "c", quantity: 9 },
      ])
    ).toEqual([
      { rate_bp: 2100, gross_minor: 501 },
      { rate_bp: 900, gross_minor: -501 },
      { rate_bp: 2100, gross_minor: 667 },
      { rate_bp: 2100, gross_minor: 1000 },
    ])
  })
})
