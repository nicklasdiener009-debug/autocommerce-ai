import fc from "fast-check"
import { toCents } from "../../../modules/stripe-checkout/money"
import {
  allocateRefund,
  groupByRate,
  spread,
  splitGross,
  toMinor,
  type InvoiceLine,
} from "../calc"
import { remainingGroups, type InvoiceDocument } from "../document"

/**
 * B122-05: VAT credit notes over partial refunds (property tests).
 * Invariants: net + vat === gross per group, no group credited above its
 * remainder, all credit notes together never exceed the invoice, and a full
 * credit gives back exactly the invoice's VAT per rate (no cent drift).
 */

const RUNS = { numRuns: 300 }
const RATES = [0, 600, 900, 1900, 2100]

const line = fc.record({
  gross: fc.integer({ min: 1, max: 2_000_000 }),
  rate: fc.constantFrom(...RATES),
})

const invoiceOf = (ls: { gross: number; rate: number }[]) => {
  const lines: InvoiceLine[] = ls.map((l) => ({
    description: "x",
    quantity: 1,
    unit_gross_minor: l.gross,
    gross_minor: l.gross,
    rate_bp: l.rate,
    kind: "item",
  }))
  return { vat: groupByRate(lines) } as unknown as InvoiceDocument
}
const asCredit = (groups: ReturnType<typeof allocateRefund>) =>
  ({
    vat: groups
      .filter((g) => g.gross_minor !== 0)
      .map((g) => ({
        rate_bp: g.rate_bp,
        gross_minor: -g.gross_minor,
        net_minor: -g.net_minor,
        vat_minor: -g.vat_minor,
      })),
  }) as unknown as InvoiceDocument

describe("toMinor (rounding)", () => {
  it("rounds ties half up on the decimal digits, as checkout counts captured money", () => {
    expect(toMinor("1.005")).toBe(101)
    expect(toMinor(1.005)).toBe(101)
    expect(toMinor("1.255")).toBe(126)
    expect(toMinor(-1.005)).toBe(-101)
    expect(toMinor({ value: "8.264462809917355" })).toBe(826)
    expect(() => toMinor("abc")).toThrow("not a number")
    expect(() => toMinor(undefined)).toThrow("not a number")
    expect(() => toMinor(Infinity)).toThrow("not a number")
  })

  it("equals the checkout's toCents for any decimal amount up to EUR 10M", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 12n), max: 10n ** 12n }),
        fc.integer({ min: 0, max: 5 }),
        (digits, scale) => {
          const neg = digits < 0n
          const abs = (neg ? -digits : digits)
            .toString()
            .padStart(scale + 1, "0")
          const s =
            (neg ? "-" : "") +
            (scale ? `${abs.slice(0, -scale)}.${abs.slice(-scale)}` : abs)
          expect(toMinor(s)).toBe(toCents(s))
          expect(toMinor(Number(s))).toBe(toCents(Number(s)))
        }
      ),
      RUNS
    )
  })
})

describe("splitGross", () => {
  it("net + vat === gross for any amount and rate; net never above gross", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1e12, max: 1e12 }),
        fc.integer({ min: 0, max: 10000 }),
        (g, r) => {
          const s = splitGross(g, r)
          expect(s.net_minor + s.vat_minor).toBe(g)
          expect(Math.abs(s.net_minor)).toBeLessThanOrEqual(Math.abs(g))
          expect(Math.sign(s.vat_minor) * Math.sign(g)).toBeGreaterThanOrEqual(
            0
          )
        }
      ),
      RUNS
    )
  })
})

describe("spread (largest remainder)", () => {
  it("shares sum to the amount and none exceeds its capacity, also for large amounts", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 5e11 }), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (cap, f) => {
          const total = cap.reduce((s, c) => s + c, 0)
          const amount = Math.floor(total * f)
          const parts = spread(cap, amount)
          expect(parts.reduce((s, p) => s + p, 0)).toBe(amount)
          parts.forEach((p, i) => {
            expect(Number.isSafeInteger(p)).toBe(true)
            expect(p).toBeGreaterThanOrEqual(0)
            expect(p).toBeLessThanOrEqual(cap[i])
          })
        }
      ),
      RUNS
    )
  })
})

describe("credit notes over a sequence of partial refunds", () => {
  it("never exceed the invoice; the full credit returns exactly the invoice VAT per rate", () => {
    fc.assert(
      fc.property(
        fc.array(line, { minLength: 1, maxLength: 6 }),
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), {
          minLength: 1,
          maxLength: 6,
        }),
        fc.boolean(),
        (ls, fractions, finishFull) => {
          const inv = invoiceOf(ls)
          const total = inv.vat.reduce((s, g) => s + g.gross_minor, 0)
          const credits: InvoiceDocument[] = []
          for (const f of fractions) {
            const remaining = remainingGroups(inv, credits)
            const left = remaining.reduce((s, g) => s + g.gross_minor, 0)
            if (left === 0) break
            const refund = Math.max(1, Math.floor(left * f))
            const groups = allocateRefund(remaining, refund)
            expect(groups.reduce((s, g) => s + g.gross_minor, 0)).toBe(refund)
            groups.forEach((g, i) => {
              expect(g.net_minor + g.vat_minor).toBe(g.gross_minor)
              expect(g.gross_minor).toBeGreaterThanOrEqual(0)
              expect(g.gross_minor).toBeLessThanOrEqual(
                remaining[i].gross_minor
              )
              expect(g.vat_minor).toBeLessThanOrEqual(remaining[i].vat_minor)
              expect(g.vat_minor).toBeGreaterThanOrEqual(0)
            })
            credits.push(asCredit(groups))
          }
          const remaining = remainingGroups(inv, credits)
          const left = remaining.reduce((s, g) => s + g.gross_minor, 0)
          // One cent more than what is left is always refused.
          expect(() => allocateRefund(remaining, left + 1)).toThrow()
          if (finishFull && left > 0) {
            credits.push(asCredit(allocateRefund(remaining, left)))
            const end = remainingGroups(inv, credits)
            for (const g of end) {
              expect(g.gross_minor).toBe(0)
              expect(g.vat_minor).toBe(0)
              expect(g.net_minor).toBe(0)
            }
          }
          const credited = credits
            .flatMap((c) => c.vat)
            .reduce((s, g) => s - g.gross_minor, 0)
          expect(credited).toBeLessThanOrEqual(total)
        }
      ),
      RUNS
    )
  })

  it("returned lines' rates are credited first, never above the refund", () => {
    fc.assert(
      fc.property(
        fc.array(line, { minLength: 2, maxLength: 5 }),
        fc.nat(),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (ls, pickIdx, f) => {
          const inv = invoiceOf(ls)
          const g = inv.vat[pickIdx % inv.vat.length]
          const total = inv.vat.reduce((s, x) => s + x.gross_minor, 0)
          const refund = Math.max(1, Math.floor(total * f))
          const out = allocateRefund(inv.vat, refund, [
            { rate_bp: g.rate_bp, gross_minor: g.gross_minor },
          ])
          const mine = out.find((x) => x.rate_bp === g.rate_bp)!
          expect(mine.gross_minor).toBe(Math.min(refund, g.gross_minor))
          expect(out.reduce((s, x) => s + x.gross_minor, 0)).toBe(refund)
        }
      ),
      RUNS
    )
  })
})
