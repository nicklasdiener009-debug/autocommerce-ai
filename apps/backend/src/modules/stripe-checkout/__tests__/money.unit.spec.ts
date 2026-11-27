import { fromCents, toCents } from "../money"

describe("toCents / fromCents (no floating point)", () => {
  it.each([
    [12.95, 1295],
    ["12.95", 1295],
    [0.1 + 0.2, 30],
    ["25.9", 2590],
    [25.9, 2590],
    ["16.806722689", 1681],
    ["16.804999", 1680],
    ["0.005", 1],
    ["0.004999", 0],
    [1e21, 100000000000000000000000],
    ["1e-7", 0],
    [{ value: "7.5" }, 750],
    [{ numeric: 7.5, raw: { value: "7.50" }, toString: () => "7.50" }, 750],
    [10n, 1000],
  ])("toCents(%p) = %p", (input, expected) => {
    if (expected > Number.MAX_SAFE_INTEGER) {
      expect(() => toCents(input as never)).toThrow("out of range")
      return
    }
    expect(toCents(input as never)).toBe(expected)
  })

  it("rejects garbage", () => {
    for (const bad of ["", "abc", "1,5", NaN, Infinity, "12.3.4"]) {
      expect(() => toCents(bad as never)).toThrow()
    }
  })

  it("malformed provider amounts: objects, exponents and other types (R-032)", () => {
    // BigNumber-like objects without raw/value fall back to toString()
    expect(toCents({ toString: () => "12.345" } as never)).toBe(1235)
    expect(toCents({ value: "0.5" } as never)).toBe(50)
    expect(toCents({ raw: { value: 3 } } as never)).toBe(300)
    expect(toCents("1.5e1")).toBe(1500)
    for (const bad of ["1e", "1.5e+", "e5", { toString: () => "x" }]) {
      expect(() => toCents(bad as never)).toThrow("invalid amount")
    }
    for (const bad of [undefined, null, true, Symbol("x")]) {
      expect(() => toCents(bad as never)).toThrow()
    }
  })

  it.each([
    [1295, "12.95"],
    [5, "0.05"],
    [0, "0.00"],
    [100, "1.00"],
    ["2590", "25.90"],
    [-150, "-1.50"],
  ])("fromCents(%p) = %p", (input, expected) => {
    expect(fromCents(input)).toBe(expected)
  })

  it("round-trips every cent value up to 100 EUR", () => {
    for (let c = 0; c <= 10000; c++) {
      expect(toCents(fromCents(c))).toBe(c)
    }
  })

  it("fromCents rejects non-integers", () => {
    expect(() => fromCents("12.5")).toThrow()
  })
})
