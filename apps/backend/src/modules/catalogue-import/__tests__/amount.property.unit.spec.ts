import { readFileSync } from "node:fs"
import { join } from "node:path"
import fc from "fast-check"
import { parseFeed } from "../lib/parse"
import { normAmount } from "../lib/plan"
import { MAX_AMOUNT } from "../lib/schema"
import { validateFeed } from "../lib/validate"
import { toCents } from "../../stripe-checkout/money"

/**
 * AG7-17 (PROMPT-004 AG-004-02): property tests for catalogue import prices.
 * The validator accepts exactly the decimal strings > 0 and <= MAX_AMOUNT
 * with at most 2 decimals; normAmount (used to decide whether a price
 * changed) agrees with the cents conversion, so a re-import of the same
 * price never shows up as an update and a real change always does.
 */

const RUNS = { numRuns: 300 }
const SAMPLES = join(__dirname, "../../../scripts/catalogue-samples")
const sample = JSON.parse(
  readFileSync(join(SAMPLES, "demo-supplier.json"), "utf8")
)

function priceCodes(amount: unknown, currency: unknown = "eur"): string[] {
  const f = structuredClone(sample)
  f.products = [f.products[0]]
  f.products[0].variants = [f.products[0].variants[0]]
  f.products[0].variants[0].prices = [{ currency, amount }]
  const v = validateFeed(parseFeed(JSON.stringify(f), "json"), {
    imageHosts: ["img.example.test"],
  })
  return v.invalid.flatMap((i) => i.errors.map((e) => e.code))
}

/** Valid amounts: 0.01 .. MAX_AMOUNT, written with 0, 1 or 2 decimals. */
const validCents = fc.integer({ min: 1, max: MAX_AMOUNT * 100 })
const asAmount = (c: number, decimals: 0 | 1 | 2) => {
  const s = (BigInt(c) / 100n).toString()
  const frac = (c % 100).toString().padStart(2, "0")
  if (decimals === 2) return `${s}.${frac}`
  if (decimals === 1 && frac[1] === "0") return `${s}.${frac[0]}`
  if (decimals === 0 && frac === "00") return s
  return `${s}.${frac}`
}
const validAmount = fc
  .tuple(validCents, fc.constantFrom<0 | 1 | 2>(0, 1, 2))
  .map(([c, d]) => ({ cents: c, amount: asAmount(c, d) }))

describe("catalogue price properties", () => {
  it("accepts every amount in range with at most 2 decimals", () => {
    fc.assert(
      fc.property(validAmount, ({ amount }) => {
        expect(priceCodes(amount)).not.toContain("invalid_price")
      }),
      RUNS
    )
  })

  it("rejects negative, zero, over-limit, over-precise and non-decimal amounts", () => {
    const invalid = fc.oneof(
      validAmount.map(({ amount }) => `-${amount}`),
      fc.constantFrom("0", "0.0", "0.00", "000"),
      fc
        .integer({ min: MAX_AMOUNT * 100 + 1, max: 99_999_999 })
        .map((c) => asAmount(c, 2)),
      fc
        .tuple(validCents, fc.integer({ min: 1, max: 9 }))
        .map(([c, d]) => `${asAmount(c, 2)}${d}`),
      fc.constantFrom(
        "1e2",
        "1,00",
        " 1.00",
        "€1",
        "0x10",
        "1.",
        ".5",
        "NaN",
        "Infinity",
        ""
      )
    )
    fc.assert(
      fc.property(invalid, (amount) => {
        expect(priceCodes(amount)).toContain("invalid_price")
      }),
      RUNS
    )
  })

  it("rejects amounts that are not strings and currencies other than eur", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.double(), fc.integer(), fc.constant(null)),
        (amount) => {
          expect(priceCodes(amount).length).toBeGreaterThan(0)
        }
      ),
      { numRuns: 50 }
    )
    expect(priceCodes("1.00", "usd")).toContain("invalid_currency")
  })

  it("normAmount agrees with exact cents for every valid amount and stored representation", () => {
    fc.assert(
      fc.property(validAmount, ({ cents, amount }) => {
        const n = normAmount(amount)
        expect(n).toMatch(/^\d+\.\d{2}$/)
        expect(toCents(n)).toBe(cents)
        // Medusa stores the price as a number: the same price is not a change.
        expect(normAmount(Number(amount))).toBe(n)
        expect(normAmount(n)).toBe(n)
      }),
      RUNS
    )
  })

  it("two amounts compare equal under normAmount exactly when their cents are equal", () => {
    fc.assert(
      fc.property(validAmount, validAmount, (a, b) => {
        expect(normAmount(a.amount) === normAmount(b.amount)).toBe(
          a.cents === b.cents
        )
      }),
      RUNS
    )
  })
})
