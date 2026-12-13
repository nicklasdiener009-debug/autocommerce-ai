import fc from "fast-check"
import { centsToTotal } from "../calc"
import { orderFactsOf } from "../issue"

/**
 * B137-06: a promotion spread over the lines leaves fractions of a cent per
 * line (Medusa BigNumber) while the charged total is whole cents. The invoice
 * must round its lines so they add up to the charged total exactly, moving no
 * line by a cent or more.
 */

/** Random whole-cent total split into n lines with fractional parts. */
const split = fc
  .record({
    total: fc.integer({ min: 1, max: 5_000_000 }),
    weights: fc.array(fc.integer({ min: 1, max: 1000 }), {
      minLength: 1,
      maxLength: 21,
    }),
  })
  .map(({ total, weights }) => {
    const w = weights.reduce((a, b) => a + b, 0)
    // exact shares in micro-cents, last line takes the rest
    let left = BigInt(total) * 1_000_000n
    const micro = weights.map((x, i) => {
      if (i === weights.length - 1) return left
      const v = (BigInt(total) * 1_000_000n * BigInt(x)) / BigInt(w)
      left -= v
      return v
    })
    const major = micro.map((m) => {
      const s = m.toString().padStart(9, "0")
      return Number(`${s.slice(0, -8)}.${s.slice(-8)}`)
    })
    return { total, major, micro }
  })

describe("centsToTotal (property)", () => {
  it("lines add up to the total and none moves by a cent or more", () => {
    fc.assert(
      fc.property(split, ({ total, major }) => {
        const cents = centsToTotal(major, total)
        expect(cents.reduce((a, b) => a + b, 0)).toBe(total)
        cents.forEach((c, i) =>
          expect(Math.abs(c - major[i] * 100)).toBeLessThan(1 + 1e-6)
        )
      }),
      { numRuns: 500 }
    )
  })

  it("whole-cent lines are unchanged", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 1_000_000 }), {
          minLength: 1,
          maxLength: 20,
        }),
        (cents) => {
          const major = cents.map((c) => c / 100)
          const total = cents.reduce((a, b) => a + b, 0)
          expect(centsToTotal(major, total)).toEqual(cents)
        }
      ),
      { numRuns: 300 }
    )
  })

  it("refuses lines that cannot reach the total", () => {
    expect(() => centsToTotal([1.0, 2.0], 302)).toThrow()
    expect(() => centsToTotal([1.0, 2.0], 299)).toThrow()
    expect(() => centsToTotal([null], 1)).toThrow()
  })
})

describe("invoice facts of a promoted order (B137-06)", () => {
  it("a fixed promotion spread over the lines invoices exactly the order total", () => {
    // 3 lines with fractions of a cent, shipping whole, total whole: before
    // the fix each line was rounded alone and the invoice was refused with
    // totals_mismatch, so the customer got no invoice.
    const order = {
      currency_code: "eur",
      display_id: 1,
      created_at: "2026-12-13T00:00:00Z",
      total: 30.0,
      items: [
        {
          id: "a",
          title: "A",
          quantity: 1,
          total: 10.004,
          tax_lines: [{ rate: 21 }],
        },
        {
          id: "b",
          title: "B",
          quantity: 1,
          total: 10.004,
          tax_lines: [{ rate: 9 }],
        },
        {
          id: "c",
          title: "C",
          quantity: 1,
          total: 5.002,
          tax_lines: [{ rate: 0 }],
        },
      ],
      shipping_methods: [
        { name: "Ship", total: 4.99, tax_lines: [{ rate: 21 }] },
      ],
      shipping_address: { country_code: "nl" },
    }
    const f = orderFactsOf(order)
    const sum =
      f.items.reduce((a, i) => a + i.gross_minor, 0) +
      f.shipping.reduce((a, s) => a + s.gross_minor, 0)
    expect([sum, f.total_minor]).toEqual([3000, 3000])
    expect(f.items.map((i) => i.gross_minor)).toEqual([1001, 1000, 500])
  })
})
