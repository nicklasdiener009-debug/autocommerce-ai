import { splitOrderRefund, type RefundSplitLine } from "../refund-split"

/** AG-015-55 (MP-2C-01..03): seeded property checks for refund-split-v1. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}
const net = (g: bigint, bp: bigint) => {
  const d = 10000n + bp
  return (2n * g * 10000n + d) / (2n * d)
}
const RATES = ["0", "600", "900", "2100"]

function scenario(r: () => number) {
  const n = 1 + Math.floor(r() * 6)
  const lines: RefundSplitLine[] = Array.from({ length: n }, (_, i) => ({
    line_id: `l${String(i).padStart(2, "0")}`,
    total: String(Math.floor(r() * 50_000)),
    vat_bp: RATES[Math.floor(r() * RATES.length)],
  }))
  const sum = lines.reduce((a, l) => a + BigInt(l.total), 0n)
  const refund = BigInt(Math.floor(r() * (Number(sum) + 1)))
  return { lines, refund, sum }
}

describe("refund-split-v1 properties (MP-2C-01)", () => {
  it("2000 random orders: gross adds up to the refund, shares stay within their line, VAT is never negative", () => {
    const r = rng(20261212)
    for (let k = 0; k < 2000; k++) {
      const { lines, refund } = scenario(r)
      const out = splitOrderRefund(String(refund), lines)
      const by = new Map(lines.map((l) => [l.line_id, BigInt(l.total)]))
      expect(out.reduce((a, o) => a + BigInt(o.gross_minor), 0n)).toBe(refund)
      for (const o of out) {
        const g = BigInt(o.gross_minor)
        const e = BigInt(o.excl_vat_minor)
        expect(g <= by.get(o.line_id)!).toBe(true)
        expect(e >= 0n && e <= g).toBe(true)
        expect(BigInt(o.vat_minor)).toBe(g - e)
      }
    }
  })

  it("the sum without VAT stays within one cent per fully refunded line of the per-rate credit note", () => {
    const r = rng(77)
    for (let k = 0; k < 2000; k++) {
      const { lines, refund } = scenario(r)
      const out = splitOrderRefund(String(refund), lines)
      for (const rate of RATES) {
        const ids = lines.filter((l) => l.vat_bp === rate).map((l) => l.line_id)
        const rows = out.filter((o) => ids.includes(o.line_id))
        const gross = rows.reduce((a, o) => a + BigInt(o.gross_minor), 0n)
        const excl = rows.reduce((a, o) => a + BigInt(o.excl_vat_minor), 0n)
        const full = rows.filter(
          (o) =>
            BigInt(o.gross_minor) > 0n &&
            BigInt(o.gross_minor) ===
              BigInt(lines.find((l) => l.line_id === o.line_id)!.total)
        ).length
        const diff = excl - net(gross, BigInt(rate))
        const bound = BigInt(full)
        expect(diff <= bound && diff >= -bound).toBe(true)
      }
    }
  })

  it("a full refund of the order refunds every line's whole total", () => {
    const r = rng(5)
    for (let k = 0; k < 500; k++) {
      const { lines, sum } = scenario(r)
      const out = splitOrderRefund(String(sum), lines)
      for (const o of out)
        expect(o.gross_minor).toBe(
          lines.find((l) => l.line_id === o.line_id)!.total
        )
    }
  })

  it("is independent of the order the lines arrive in", () => {
    const r = rng(9)
    for (let k = 0; k < 300; k++) {
      const { lines, refund } = scenario(r)
      const a = splitOrderRefund(String(refund), lines)
      const b = splitOrderRefund(String(refund), [...lines].reverse())
      expect(b).toEqual(a)
    }
  })

  it("refuses amounts that are not integer strings (no floats, no sign, no exponent)", () => {
    const lines = [{ line_id: "a", total: "1000", vat_bp: "2100" }]
    for (const bad of ["10.5", "-1", "1e3", " 5", "", "0x10", "01"])
      expect(() => splitOrderRefund(bad, lines)).toThrow()
    expect(() =>
      splitOrderRefund("1", [{ line_id: "a", total: "1000", vat_bp: "-5" }])
    ).toThrow()
  })
})

describe("refund-split-v1 cumulative refunds (MP-2C-02)", () => {
  // The entries replace the line's earlier refund_minor, so a share that
  // shrank while the order refund grew would pay a line back less than
  // before. Largest remainder did this (Alabama paradox, seeded rng 31 found
  // l04 at 61888); highest averages cannot.
  function walk(
    seed: number,
    orders: number,
    check: (
      prev: ReturnType<typeof splitOrderRefund>,
      cur: ReturnType<typeof splitOrderRefund>,
      g: bigint
    ) => void
  ) {
    const r = rng(seed)
    for (let k = 0; k < orders; k++) {
      const { lines, sum } = scenario(r)
      if (sum === 0n) continue
      let prev = splitOrderRefund("0", lines)
      const step = sum > 300n ? sum / 150n : 1n
      for (let g = step; g <= sum; g += step) {
        const cur = splitOrderRefund(String(g), lines)
        check(prev, cur, g)
        prev = cur
      }
    }
  }

  it("a bigger cumulative refund never gives a line a smaller gross share", () => {
    const bad: string[] = []
    walk(31, 400, (prev, cur, g) =>
      cur.forEach((o, i) => {
        if (BigInt(o.gross_minor) < BigInt(prev[i].gross_minor))
          bad.push(`${o.line_id}@${g}`)
      })
    )
    expect(bad).toEqual([])
  })

  it("the share without VAT may move back by rounding, never by more than 1 cent (documented in 4.7.1)", () => {
    // Per-rate exact rounding (credit-note match) re-spreads the rate's net
    // amount over the lines, so a line's excl-VAT entry can drop by 1 cent
    // while its gross share grows. Seeded rng 31 shows such drops; none > 1.
    let drops = 0
    walk(31, 400, (prev, cur) =>
      cur.forEach((o, i) => {
        const d = BigInt(prev[i].excl_vat_minor) - BigInt(o.excl_vat_minor)
        if (d > 0n) drops++
        expect(d <= 1n).toBe(true)
      })
    )
    expect(drops).toBeGreaterThan(0)
  })

  it("every cent step adds exactly one cent to exactly one line (dense walk)", () => {
    const r = rng(4242)
    for (let k = 0; k < 60; k++) {
      const lines = Array.from({ length: 2 + Math.floor(r() * 5) }, (_, i) => ({
        line_id: `l${i}`,
        total: String(Math.floor(r() * 900)),
        vat_bp: RATES[Math.floor(r() * RATES.length)],
      }))
      const sum = lines.reduce((a, l) => a + BigInt(l.total), 0n)
      let prev = splitOrderRefund("0", lines)
      for (let g = 1n; g <= sum; g++) {
        const cur = splitOrderRefund(String(g), lines)
        const up = cur.map(
          (o, i) => BigInt(o.gross_minor) - BigInt(prev[i].gross_minor)
        )
        expect(up.filter((d) => d === 1n).length).toBe(1)
        expect(up.filter((d) => d !== 0n && d !== 1n)).toEqual([])
        prev = cur
      }
    }
  })
})
