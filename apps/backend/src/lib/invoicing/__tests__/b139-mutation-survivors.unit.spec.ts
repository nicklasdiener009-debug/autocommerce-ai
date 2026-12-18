import {
  assertInt,
  creditSplit,
  rateToBp,
  spread,
  splitGross,
  type VatGroup,
} from "../calc"

/**
 * B139-03: tests that kill surviving mutants of invoicing/calc.ts (Stryker run
 * 2026-12-13). Inputs were found by brute force over small cases and the
 * expected values are hand-checkable.
 */
const group = (gross: number, rate_bp: number): VatGroup => {
  const s = splitGross(gross, rate_bp)
  return {
    rate_bp,
    gross_minor: gross,
    net_minor: s.net_minor,
    vat_minor: s.vat_minor,
  }
}

describe("spread: largest remainder tie-breaks and clamp", () => {
  it("gives the extra cent to the group with the larger remainder, never above capacity", () => {
    // The second group has the larger remainder (2/3 vs 1/3).
    expect(spread([1, 2], 1)).toEqual([0, 1])
    // Equal remainders favour the larger remaining capacity.
    expect(spread([1, 3], 2)).toEqual([0, 2])
  })
  it("breaks equal remainders by earlier index", () => {
    expect(spread([3, 3, 3], 2)).toEqual([1, 1, 0])
  })
  it("is exact when the amount equals the capacity and rejects out-of-range amounts", () => {
    expect(spread([4, 6], 10)).toEqual([4, 6])
    expect(spread([4, 6], 0)).toEqual([0, 0])
    expect(() => spread([4, 6], 11)).toThrow("remaining capacity")
    expect(() => spread([4, 6], -1)).toThrow("remaining capacity")
    expect(spread([0, 0], 0)).toEqual([0, 0])
  })
})

describe("creditSplit bounds", () => {
  it("credits the VAT difference of the remainder, within 0..min(gross, remaining VAT)", () => {
    // 21%: gross 3 has VAT 1; crediting 1 leaves gross 2 with VAT 0 -> credit takes VAT 1 of the credit
    expect(creditSplit(group(3, 2100), 1)).toEqual({
      net_minor: 0,
      vat_minor: 1,
    })
    // gross 4 (VAT 1): crediting 1 leaves 3 (VAT 1) -> the credit carries no VAT
    expect(creditSplit(group(4, 2100), 1)).toEqual({
      net_minor: 1,
      vat_minor: 0,
    })
  })
  it("clamps an inconsistent remainder: never more VAT than the credit, never negative", () => {
    // remainder says all VAT, no net (older credit notes): VAT capped by the credit
    const g: VatGroup = {
      rate_bp: 2100,
      gross_minor: 2,
      net_minor: 0,
      vat_minor: 2,
    }
    expect(creditSplit(g, 1)).toEqual({ net_minor: 0, vat_minor: 1 })
    // remainder says no VAT at all: VAT stays 0, not negative
    const h: VatGroup = {
      rate_bp: 2100,
      gross_minor: 4,
      net_minor: 4,
      vat_minor: 0,
    }
    expect(creditSplit(h, 1)).toEqual({ net_minor: 1, vat_minor: 0 })
  })
  it("a full credit returns exactly the remainder", () => {
    const g = group(121, 2100)
    expect(creditSplit(g, 121)).toEqual({
      net_minor: 100,
      vat_minor: 21,
    })
  })
})

describe("input guards", () => {
  it("assertInt rejects non-numbers, floats and unsafe integers, and names the field", () => {
    expect(assertInt(5, "x")).toBe(5)
    expect(() => assertInt("5", "refund")).toThrow("refund is not an integer")
    expect(() => assertInt(1.5, "gross")).toThrow("gross is not an integer")
    expect(() => assertInt(Number.MAX_SAFE_INTEGER + 1, "g")).toThrow()
    expect(() => assertInt(NaN, "g")).toThrow()
    expect(() => assertInt(undefined, "g")).toThrow()
  })
  it("rateToBp accepts 0 and 100 inclusive and refuses outside", () => {
    expect(rateToBp(0)).toBe(0)
    expect(rateToBp(100)).toBe(10000)
    expect(rateToBp(19.5)).toBe(1950)
    expect(rateToBp(19.125)).toBe(1913)
    expect(rateToBp(19.124)).toBe(1912)
    expect(() => rateToBp(-0.01)).toThrow("invalid VAT rate")
    expect(() => rateToBp(100.01)).toThrow("invalid VAT rate")
    expect(() => rateToBp("x")).toThrow("invalid VAT rate")
  })
})
