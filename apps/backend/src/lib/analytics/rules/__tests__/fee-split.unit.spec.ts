import fc from "fast-check"
import { splitOrderFee } from ".."

const sum = (xs: string[]) => xs.reduce((a, b) => a + BigInt(b), 0n)
const orderFee = (total: bigint, bp: bigint, fixed: bigint) =>
  (total * bp + 9999n) / 10000n + fixed

describe("splitOrderFee", () => {
  it("rounds the percentage up once per order and adds the fixed part", () => {
    // ceil(2499 * 150 / 10000) = ceil(37.485) = 38, + 25
    expect(splitOrderFee("2499", "150", "25", ["2499"])).toEqual(["63"])
  })

  it("splits by line value with leftover cents to the largest remainder", () => {
    // fee 10, weights 1:1:1 -> 3.33 each, leftover 1 to the first (tie)
    expect(splitOrderFee("300", "0", "10", ["100", "100", "100"])).toEqual([
      "4",
      "3",
      "3",
    ])
    // fee 10, weights 1:2:7 -> exact 1, 2, 7
    expect(splitOrderFee("1000", "0", "10", ["100", "200", "700"])).toEqual([
      "1",
      "2",
      "7",
    ])
    // fee 7 over 10:20:30 -> 1.1667, 2.3333, 3.5 -> floors 1,2,3, leftover 1
    // to the largest remainder (line 3: .5)
    expect(splitOrderFee("60", "0", "7", ["10", "20", "30"])).toEqual([
      "1",
      "2",
      "4",
    ])
  })

  it("treats lines as equal when every line total is 0", () => {
    expect(splitOrderFee("0", "150", "25", ["0", "0"])).toEqual(["13", "12"])
  })

  it("gives a zero line no share when other lines have value", () => {
    expect(splitOrderFee("500", "0", "25", ["0", "500"])).toEqual(["0", "25"])
  })

  it("refuses malformed input", () => {
    expect(() => splitOrderFee("1", "0", "0", [])).toThrow(/at least one line/)
    expect(() => splitOrderFee("-1", "0", "0", ["1"])).toThrow(/order_total/)
    expect(() => splitOrderFee("1", "1.5", "0", ["1"])).toThrow(/fee_bp/)
    expect(() => splitOrderFee("1", "0", "x", ["1"])).toThrow(/fee_fixed/)
    expect(() => splitOrderFee("1", "0", "0", ["01"])).toThrow(/line_total/)
  })

  const lines = fc.array(fc.bigInt({ min: 0n, max: 10n ** 7n }), {
    minLength: 1,
    maxLength: 12,
  })
  const args = fc.record({
    lines,
    extra: fc.bigInt({ min: 0n, max: 10n ** 5n }),
    bp: fc.bigInt({ min: 0n, max: 10000n }),
    fixed: fc.bigInt({ min: 0n, max: 10n ** 4n }),
  })
  const run = (
    a: typeof args extends fc.Arbitrary<infer T> ? T : never,
    ls: bigint[] = a.lines
  ) => {
    const total = ls.reduce((x, y) => x + y, 0n) + a.extra
    return splitOrderFee(
      String(total),
      String(a.bp),
      String(a.fixed),
      ls.map(String)
    )
  }

  it("always adds up to the order fee and is never negative (property)", () => {
    fc.assert(
      fc.property(args, (a) => {
        const shares = run(a)
        const total = a.lines.reduce((x, y) => x + y, 0n) + a.extra
        expect(sum(shares)).toBe(orderFee(total, a.bp, a.fixed))
        for (const s of shares) expect(BigInt(s)).toBeGreaterThanOrEqual(0n)
      })
    )
  })

  it("gives each line its exact share rounded down or up by one (property)", () => {
    fc.assert(
      fc.property(args, (a) => {
        const shares = run(a).map(BigInt)
        const total = a.lines.reduce((x, y) => x + y, 0n) + a.extra
        const fee = orderFee(total, a.bp, a.fixed)
        const w = a.lines.reduce((x, y) => x + y, 0n)
        a.lines.forEach((l, i) => {
          const floor = w === 0n ? fee / BigInt(a.lines.length) : (fee * l) / w
          expect([floor, floor + 1n]).toContain(shares[i])
        })
      })
    )
  })

  it("does not depend on line order apart from the tie rule (property)", () => {
    fc.assert(
      fc.property(args, fc.func(fc.integer()), (a, key) => {
        const w = a.lines.reduce((x, y) => x + y, 0n)
        const total = w + a.extra
        const fee = orderFee(total, a.bp, a.fixed)
        // Only without ties among remainders is the result order free.
        const rem = a.lines.map((l) => (w === 0n ? 0n : (fee * l) % w))
        fc.pre(new Set(rem).size === rem.length)
        const idx = a.lines.map((_, i) => i)
        const perm = [...idx].sort((x, y) => key(x) - key(y) || x - y)
        const base = run(a)
        const shuffled = run(
          a,
          perm.map((i) => a.lines[i])
        )
        perm.forEach((orig, pos) => expect(shuffled[pos]).toBe(base[orig]))
      })
    )
  })

  it("gives a tie's leftover cent to the earlier line (property)", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 6n }),
        fc.integer({ min: 2, max: 9 }),
        fc.bigInt({ min: 0n, max: 10n ** 4n }),
        (value, n, fixed) => {
          const shares = splitOrderFee(
            String(value * BigInt(n)),
            "0",
            String(fixed),
            Array.from({ length: n }, () => String(value))
          ).map(BigInt)
          for (let i = 1; i < n; i++) {
            expect(shares[i - 1]).toBeGreaterThanOrEqual(shares[i])
          }
        }
      )
    )
  })
})
