import {
  highestAverages,
  largestRemainder,
  REFUND_SPLIT_RULE,
  splitOrderRefund,
} from "../refund-split"

/** contribution-v1 net-of-VAT, half up, written out independently. */
const net = (g: number, bp: number) =>
  Math.floor((2 * g * 10000 + (10000 + bp)) / (2 * (10000 + bp)))

describe("highestAverages (MP-2C-02)", () => {
  /** Reference: one cent at a time from 0, to max w/(p+1), ties earlier. */
  const greedy = (t: bigint, w: bigint[]) => {
    const p = w.map(() => 0n)
    for (let c = 0n; c < t; c++) {
      let b = -1
      w.forEach((x, i) => {
        if (x > 0n && (b < 0 || x * (p[b] + 1n) > w[b] * (p[i] + 1n))) b = i
      })
      p[b] += 1n
    }
    return p
  }
  it("equals the cent-by-cent greedy (so it is house-monotone), stays within its weights", () => {
    let s = 7
    const r = () => (
      (s = (s * 1103515245 + 12345) % 2147483648),
      s / 2147483648
    )
    for (let k = 0; k < 300; k++) {
      const w = Array.from({ length: 1 + Math.floor(r() * 6) }, () =>
        BigInt(Math.floor(r() * (r() < 0.2 ? 3 : 400)))
      )
      const sum = w.reduce((a, b) => a + b, 0n)
      if (sum === 0n) continue
      const t = BigInt(Math.floor(r() * (Number(sum) + 1)))
      const got = highestAverages(t, w)
      expect(got).toEqual(greedy(t, w))
      got.forEach((x, i) => {
        expect(x <= w[i]).toBe(true)
        expect(x >= (t * w[i]) / sum).toBe(true)
      })
    }
  })
  it("worked example, ties to the earlier part, zero weights, full amount", () => {
    expect(highestAverages(250n, [333n, 1002n])).toEqual([62n, 188n])
    expect(highestAverages(1n, [5n, 5n])).toEqual([1n, 0n])
    expect(highestAverages(3n, [0n, 4n, 0n])).toEqual([0n, 3n, 0n])
    expect(highestAverages(9n, [2n, 7n])).toEqual([2n, 7n])
    expect(highestAverages(0n, [0n, 0n])).toEqual([0n, 0n])
  })
  it("refuses a negative total or weight and a total above the weights", () => {
    expect(() => highestAverages(-1n, [1n])).toThrow(/non-negative/)
    expect(() => highestAverages(1n, [2n, -1n])).toThrow(/non-negative/)
    expect(() => highestAverages(4n, [1n, 2n])).toThrow(/within/)
  })
})

describe("largestRemainder", () => {
  it("is cent-exact, gives leftovers to the largest remainders, ties to the earlier part", () => {
    expect(largestRemainder(100n, [1n, 1n, 1n])).toEqual([34n, 33n, 33n])
    expect(largestRemainder(250n, [333n, 1002n])).toEqual([62n, 188n])
    expect(largestRemainder(0n, [5n, 7n])).toEqual([0n, 0n])
    expect(largestRemainder(3n, [0n, 0n])).toEqual([2n, 1n])
  })
  it("refuses a negative total or weight", () => {
    expect(() => largestRemainder(-1n, [1n])).toThrow(/non-negative/)
    expect(() => largestRemainder(1n, [2n, -1n])).toThrow(/non-negative/)
  })
})

describe("splitOrderRefund (refund-split-v1)", () => {
  it("names its rule", () => expect(REFUND_SPLIT_RULE).toBe("refund-split-v1"))

  it("one line: the whole refund, without VAT half up", () => {
    expect(
      splitOrderRefund("777", [
        { line_id: "l1", total: "3108", vat_bp: "1900" },
      ])
    ).toEqual([
      {
        line_id: "l1",
        gross_minor: "777",
        excl_vat_minor: String(net(777, 1900)),
        vat_minor: String(777 - net(777, 1900)),
      },
    ])
  })

  it("splits 2.50 over 3.33 and 10.02 at 21 % to the cent (worked example in 4.7.1)", () => {
    const r = splitOrderRefund("250", [
      { line_id: "l2", total: "1002", vat_bp: "2100" },
      { line_id: "l1", total: "333", vat_bp: "2100" },
    ])
    // Gross: 250 * 333 / 1335 = 62.36, 250 * 1002 / 1335 = 187.64 -> 62 + 188.
    // Without VAT: 250 / 1.21 = 206.6 -> 207; 207 * 62 / 250 = 51.3,
    // 207 * 188 / 250 = 155.7 -> 51 + 156.
    expect(r).toEqual([
      {
        line_id: "l1",
        gross_minor: "62",
        excl_vat_minor: "51",
        vat_minor: "11",
      },
      {
        line_id: "l2",
        gross_minor: "188",
        excl_vat_minor: "156",
        vat_minor: "32",
      },
    ])
  })

  it("rounds once per VAT rate, so lines add up to the per-rate credit note", () => {
    const lines = [
      { line_id: "a", total: "1000", vat_bp: "2100" },
      { line_id: "b", total: "1000", vat_bp: "900" },
      { line_id: "c", total: "1001", vat_bp: "2100" },
    ]
    const r = splitOrderRefund("1500", lines)
    const sum = (k: "gross_minor" | "excl_vat_minor", ids: string[]) =>
      r
        .filter((x) => ids.includes(x.line_id))
        .reduce((a, x) => a + Number(x[k]), 0)
    expect(sum("gross_minor", ["a", "b", "c"])).toBe(1500)
    const g21 = sum("gross_minor", ["a", "c"])
    const g9 = sum("gross_minor", ["b"])
    expect(sum("excl_vat_minor", ["a", "c"])).toBe(net(g21, 2100))
    expect(sum("excl_vat_minor", ["b"])).toBe(net(g9, 900))
    for (const x of r)
      expect(Number(x.gross_minor)).toBe(
        Number(x.excl_vat_minor) + Number(x.vat_minor)
      )
  })

  it("never gives a line more than its total and is the same for every line order", () => {
    const lines = [
      { line_id: "x", total: "1", vat_bp: "2100" },
      { line_id: "y", total: "99999", vat_bp: "2100" },
      { line_id: "z", total: "0", vat_bp: "2100" },
    ]
    for (const g of ["0", "1", "50000", "100000"]) {
      const r = splitOrderRefund(g, lines)
      expect(splitOrderRefund(g, [...lines].reverse())).toEqual(r)
      r.forEach((x) => {
        const total = Number(lines.find((l) => l.line_id === x.line_id)!.total)
        expect(Number(x.gross_minor)).toBeLessThanOrEqual(total)
        expect(Number(x.vat_minor)).toBeGreaterThanOrEqual(0)
      })
    }
    // A full refund refunds each line exactly.
    expect(splitOrderRefund("100000", lines).map((x) => x.gross_minor)).toEqual(
      ["1", "99999", "0"]
    )
  })

  it("gives every line a share, 0 included (cumulative replace)", () => {
    expect(
      splitOrderRefund("0", [
        { line_id: "a", total: "500", vat_bp: "2100" },
        { line_id: "b", total: "500", vat_bp: "2100" },
      ]).map((x) => [x.line_id, x.gross_minor, x.excl_vat_minor])
    ).toEqual([
      ["a", "0", "0"],
      ["b", "0", "0"],
    ])
  })

  it("a fully refunded line refunds exactly its revenue without VAT (keeps 0 cents)", () => {
    // Two lines of 1.00 at 21 %: revenue without VAT 83 + 83 under contribution-v1.
    const lines = [
      { line_id: "a", total: "100", vat_bp: "2100" },
      { line_id: "b", total: "100", vat_bp: "2100" },
    ]
    expect(splitOrderRefund("200", lines).map((x) => x.excl_vat_minor)).toEqual(
      [String(net(100, 2100)), String(net(100, 2100))]
    )
    // The leftover cent makes line a (total 0.01) fully refunded: it is
    // pinned at its own revenue without VAT; line b gets the rest of the rate.
    const r = splitOrderRefund("2", [
      { line_id: "a", total: "1", vat_bp: "2100" },
      { line_id: "b", total: "2", vat_bp: "2100" },
    ])
    expect(r.map((x) => [x.gross_minor, x.excl_vat_minor])).toEqual([
      ["1", String(net(1, 2100))],
      ["1", String(net(2, 2100) - net(1, 2100))],
    ])
  })

  it("refuses a refund above the line totals, no lines, bad amounts and repeated lines", () => {
    const l = { line_id: "a", total: "500", vat_bp: "2100" }
    expect(() => splitOrderRefund("501", [l])).toThrow(/larger than/)
    expect(() => splitOrderRefund("1", [])).toThrow(/at least one line/)
    expect(() => splitOrderRefund("-1", [l])).toThrow()
    expect(() => splitOrderRefund("1.5", [l])).toThrow()
    expect(() => splitOrderRefund("1", [{ ...l, vat_bp: "x" }])).toThrow()
    expect(() => splitOrderRefund("1", [l, l])).toThrow(/unique/)
  })
})
