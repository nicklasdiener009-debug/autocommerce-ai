import fc from "fast-check"
import { fromCents, toCents } from "../money"

/**
 * AG7-17 (PROMPT-004 AG-004-02): property tests for the EUR <-> cents
 * contract (first-shopping-journey.md section 1.2): exact, no floating point,
 * half up away from zero at the third decimal, one answer for every way
 * Medusa represents an amount, and a refusal for anything else.
 */

const RUNS = { numRuns: 500 }
/** Up to 10 billion EUR in cents: far beyond any order, still exact as a Number. */
const MAX_CENTS = 1_000_000_000_000
const cents = fc.integer({ min: -MAX_CENTS, max: MAX_CENTS })
const digits = (min: number, max: number) =>
  fc.stringMatching(new RegExp(`^\\d{${min},${max}}$`))

describe("toCents / fromCents properties", () => {
  it("round-trips every integer cent amount through its decimal string", () => {
    fc.assert(
      fc.property(cents, (c) => {
        const s = fromCents(c)
        expect(s).toMatch(/^-?\d+\.\d{2}$/)
        expect(s).not.toBe("-0.00")
        expect(toCents(s)).toBe(c)
      }),
      RUNS
    )
  })

  it("gives the same cents for a number, a string, exponent notation and BigNumber-like objects", () => {
    fc.assert(
      fc.property(cents, (c) => {
        const n = Number(fromCents(c))
        const expected = toCents(fromCents(c))
        expect(toCents(n)).toBe(expected)
        expect(toCents(String(n))).toBe(expected)
        expect(toCents(n.toExponential())).toBe(expected)
        expect(
          toCents({
            numeric: n,
            raw: { value: fromCents(c) },
            toString: () => String(n),
          })
        ).toBe(expected)
        expect(toCents({ value: n })).toBe(expected)
        expect(toCents(BigInt(Math.trunc(c / 100)))).toBe(
          Math.trunc(c / 100) * 100 || 0
        )
      }),
      RUNS
    )
  })

  it("rounds any decimal string to the nearest cent, ties away from zero, always a safe integer", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        digits(1, 9),
        digits(0, 8),
        (neg, int, frac) => {
          const s = `${neg ? "-" : ""}${int}${frac ? "." + frac : ""}`
          const c = toCents(s)
          expect(Number.isSafeInteger(c)).toBe(true)
          // Exact arithmetic: value * 10^k as a BigInt, compared with c * 10^k / 100.
          const k = BigInt(frac.length)
          const scale = 10n ** k
          const exact = BigInt(int + frac) * (neg ? -1n : 1n) // value * 10^k
          const diff2 = 2n * (BigInt(c) * scale - exact * 100n) // 2 * error, in units of 10^-k cents
          const abs = diff2 < 0n ? -diff2 : diff2
          expect(abs <= 100n * scale).toBe(true)
          if (abs === 100n * scale) {
            // A tie (exactly half a cent) goes away from zero.
            const absC = BigInt(Math.abs(c))
            const absExact = exact < 0n ? -exact : exact
            expect(absC * scale > absExact * 100n).toBe(true)
          }
        }
      ),
      RUNS
    )
  })

  it("is symmetric and monotonic", () => {
    fc.assert(
      fc.property(
        digits(1, 6),
        digits(0, 5),
        digits(1, 6),
        digits(0, 5),
        (i1, f1, i2, f2) => {
          const a = `${i1}.${f1 || "0"}`
          const b = `${i2}.${f2 || "0"}`
          expect(toCents(`-${a}`)).toBe(-toCents(a) || 0)
          // Compare exactly: pad both fractions to the same length.
          const len = Math.max(f1.length, f2.length, 1)
          const ea = BigInt(i1 + (f1 || "0").padEnd(len, "0"))
          const eb = BigInt(i2 + (f2 || "0").padEnd(len, "0"))
          if (ea <= eb) {
            expect(toCents(a)).toBeLessThanOrEqual(toCents(b))
          }
        }
      ),
      RUNS
    )
  })

  it("refuses malformed strings, non-finite numbers and amounts beyond the safe range", () => {
    const wellFormed = /^\s*-?\d+(\.\d+)?(e[+-]?\d+)?\s*$/i
    fc.assert(
      fc.property(
        fc.string({ maxLength: 20 }).filter((s) => !wellFormed.test(s)),
        (s) => {
          expect(() => toCents(s)).toThrow()
        }
      ),
      RUNS
    )
    for (const bad of [
      NaN,
      Infinity,
      -Infinity,
      "1e",
      "1.2.3",
      "€10",
      "10,00",
      "",
      " ",
      "0x10",
      "+1",
    ]) {
      expect(() => toCents(bad as never)).toThrow()
    }
    fc.assert(
      fc.property(
        fc.bigInt({
          min: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
          max: 10n ** 30n,
        }),
        (big) => {
          expect(() => toCents(`${big}`)).toThrow("amount out of range")
          expect(() => toCents(`-${big}`)).toThrow("amount out of range")
        }
      ),
      { numRuns: 100 }
    )
  })

  it("fromCents refuses anything that is not an integer", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.double({ noInteger: true, noDefaultInfinity: true, noNaN: true }),
          fc.string({ maxLength: 12 }).filter((s) => !/^\s*-?\d+\s*$/.test(s))
        ),
        (v) => {
          expect(() => fromCents(v as never)).toThrow(
            "cents must be an integer"
          )
        }
      ),
      RUNS
    )
  })
})
