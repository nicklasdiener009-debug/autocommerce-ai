import fc from "fast-check"
import {
  formatMinor,
  minorDigits,
  normaliseAttributes,
  normaliseStock,
  normaliseText,
  NormaliseError,
  parseMoney,
  tryParseMoney,
  validateGtin,
} from ".."

/**
 * Property-based tests (supplier-pipeline.md section 16, fast-check 4.10.2).
 * Invariants over generated inputs, not examples. A fixed seed keeps CI
 * reproducible; failures print the shrunk counter-example.
 */
const params = { numRuns: 400, seed: 20261129 }

/** Text that mixes HTML, entities, controls, odd spaces and combining marks. */
const nasty = fc
  .array(
    fc.oneof(
      fc.string({ maxLength: 12 }),
      fc.constantFrom(
        "<p>",
        "</p>",
        "<b>",
        "<br/>",
        "<script>x</script>",
        "<!--c-->",
        "<li>",
        "&amp;",
        "&lt;",
        "&gt;",
        "&#65;",
        "&#x202E;",
        "&#0;",
        "&nbsp;",
        "&amp;lt;",
        "&#65533;",
        "&#xFFFD;",
        "&amp;#65533;",
        "\u0000",
        "\u0007",
        "​",
        "‮",
        "\r\n",
        "\n\n\n",
        "\t",
        " ",
        "é",
        ";",
        "ß",
        "<",
        ">",
        "&",
        ";",
        "\u{1F600}"
      ),
      fc.string({ unit: "grapheme", maxLength: 6 })
    ),
    { maxLength: 30 }
  )
  .map((parts) => parts.join(""))

const tryText = (s: string, opts: Parameters<typeof normaliseText>[1]) => {
  try {
    return normaliseText(s, opts)
  } catch (e) {
    if (e instanceof NormaliseError) return null
    throw e
  }
}

describe("text normalisation properties", () => {
  it("is deterministic and idempotent: n(n(x)) = n(x)", () => {
    fc.assert(
      fc.property(
        nasty,
        fc.boolean(),
        fc.option(fc.integer({ min: 1, max: 60 }), { nil: undefined }),
        (s, multiline, max) => {
          const a = tryText(s, { multiline, max })
          const b = tryText(s, { multiline, max })
          expect(a).toEqual(b)
          if (!a || a.value === undefined) return
          const again = normaliseText(a.value, { multiline, max })
          expect(again.value).toBe(a.value)
          expect(again.changed).toBe(false)
        }
      ),
      params
    )
  })

  it("never exceeds the limit and never keeps controls, tags or bidi characters", () => {
    fc.assert(
      fc.property(
        nasty,
        fc.boolean(),
        fc.integer({ min: 1, max: 80 }),
        (s, multiline, max) => {
          const r = tryText(s, { multiline, max })
          if (!r || r.value === undefined) return
          expect(r.value.length).toBeLessThanOrEqual(max)
          expect(r.value).not.toMatch(
            /[\u0000-\u0009\u000B-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩﻿]/
          )
          expect(r.value).not.toMatch(
            /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/
          )
          expect(r.value).not.toMatch(
            /&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|amp|lt|gt|quot|nbsp);/
          )
          if (!multiline) expect(r.value).not.toContain("\n")
          expect(r.value).toBe(r.value.trim())
          expect(r.value).toBe(r.value.normalize("NFC"))
          expect(r.value).not.toMatch(
            /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
          )
        }
      ),
      params
    )
  })

  it("leaves plain words untouched", () => {
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[A-Za-zÄÖÜäöüß0-9]{1,10}$/), {
          minLength: 1,
          maxLength: 8,
        }),
        (words) => {
          const s = words.join(" ")
          expect(normaliseText(s).value).toBe(s)
        }
      ),
      params
    )
  })
})

const currencies = fc.constantFrom("EUR", "JPY", "KWD", "USD", "CLF")
const allowed = ["JPY", "KWD", "USD", "CLF"]

describe("money properties", () => {
  it("round-trips minor units through text in every separator style", () => {
    fc.assert(
      fc.property(
        currencies,
        fc.bigInt({ min: 1n, max: 10_000_000n }),
        fc.constantFrom(
          { decimal_separator: "." as const, thousands_separator: "" as const },
          {
            decimal_separator: "," as const,
            thousands_separator: "." as const,
          },
          {
            decimal_separator: "." as const,
            thousands_separator: "," as const,
          },
          { decimal_separator: "," as const, thousands_separator: " " as const }
        ),
        fc.boolean(),
        (currency, major, fmt, group) => {
          const digits = minorDigits(currency)
          const minor = major * 10n ** BigInt(digits) - (digits ? 1n : 0n)
          if (minor <= 0n) return
          const canonical = formatMinor({
            currency,
            amount_minor: minor.toString(),
          })
          let [whole, frac] = canonical.split(".")
          if (group && fmt.thousands_separator)
            whole = whole.replace(
              /\B(?=(\d{3})+(?!\d))/g,
              fmt.thousands_separator
            )
          const text =
            frac !== undefined
              ? `${whole}${fmt.decimal_separator}${frac}`
              : whole
          const m = parseMoney(text, currency, {
            ...fmt,
            allowed_currencies: allowed,
          })
          expect(m).toEqual({ currency, amount_minor: minor.toString() })
          expect(m.amount_minor).toMatch(/^[1-9][0-9]*$/)
        }
      ),
      params
    )
  })

  it("never yields floats, zero or negatives, for any input text", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 15 }),
          fc.stringMatching(/^-?[0-9]{0,9}([.,][0-9]{0,4})?(e[0-9])?$/)
        ),
        currencies,
        fc.constantFrom("." as const, "," as const),
        (text, currency, dec) => {
          const r = tryParseMoney(text, currency, {
            decimal_separator: dec,
            allowed_currencies: allowed,
          })
          if (!r.ok) {
            expect(["invalid_amount", "invalid_currency"]).toContain(r.code)
            return
          }
          expect(r.value.amount_minor).toMatch(/^[1-9][0-9]*$/)
          expect(BigInt(r.value.amount_minor) > 0n).toBe(true)
        }
      ),
      params
    )
  })

  it("rejects currencies outside the ISO list or the supplier's configuration", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z]{2,4}$/), (code) => {
        const r = tryParseMoney("1", code, { decimal_separator: "." })
        if (code === "EUR") expect(r.ok).toBe(true)
        else expect(r).toMatchObject({ ok: false, code: "invalid_currency" })
      }),
      params
    )
  })
})

/** Independent GS1 check: weights 1,3 from the left on the 13-digit padded body. */
function referenceGtin(digits: string): boolean {
  if (![8, 12, 13, 14].includes(digits.length) || !/^\d+$/.test(digits))
    return false
  if (/^0+$/.test(digits)) return false
  const d = digits.padStart(14, "0").split("").map(Number)
  const sum = d
    .slice(0, 13)
    .reduce((s, x, i) => s + x * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === d[13]
}

describe("GTIN properties", () => {
  it("agrees with an independent check-digit implementation", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.stringMatching(/^[0-9]{8}$/),
          fc.stringMatching(/^[0-9]{12,14}$/),
          fc.stringMatching(/^[0-9]{1,16}$/),
          fc.string({ maxLength: 16 })
        ),
        (s) => {
          expect(validateGtin(s).ok).toBe(referenceGtin(s))
        }
      ),
      { ...params, numRuns: 2000 }
    )
  })

  it("every body has exactly one valid check digit, and gtin14 is idempotent", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[0-9]{12}$/), (body) => {
        const valid = Array.from({ length: 10 }, (_, d) =>
          validateGtin(body + d)
        ).filter((r) => r.ok)
        if (/^0+$/.test(body)) return
        expect(valid).toHaveLength(1)
        const r = valid[0] as { gtin14: string }
        expect(validateGtin(r.gtin14)).toMatchObject({
          ok: true,
          gtin14: r.gtin14,
        })
      }),
      params
    )
  })
})

describe("stock properties", () => {
  it("quantities are integers 0..1,000,000 or rejected; missing is never in stock", () => {
    fc.assert(
      fc.property(
        fc.option(
          fc.constantFrom(
            "in_stock",
            "out_of_stock",
            "preorder",
            "auf Lager",
            "??"
          ),
          { nil: undefined }
        ),
        fc.option(
          fc.oneof(
            fc.integer({ min: -5, max: 2_000_000 }),
            fc.double(),
            fc.string({ maxLength: 8 })
          ),
          { nil: undefined }
        ),
        (state, qty) => {
          let r
          try {
            r = normaliseStock(state, qty, { "auf lager": "in_stock" })
          } catch (e) {
            expect(e).toBeInstanceOf(NormaliseError)
            expect(["invalid_quantity", "conflicting_stock"]).toContain(
              (e as NormaliseError).code
            )
            return
          }
          if (r.quantity !== undefined) {
            expect(Number.isInteger(r.quantity)).toBe(true)
            expect(r.quantity).toBeGreaterThanOrEqual(0)
            expect(r.quantity).toBeLessThanOrEqual(1_000_000)
          }
          if (state === undefined && r.quantity === undefined)
            expect(r.stock_state).toBe("unknown")
          if (r.stock_state === "out_of_stock") expect(r.quantity ?? 0).toBe(0)
          // idempotent: its own output normalises to itself
          expect(normaliseStock(r.stock_state, r.quantity)).toEqual({
            stock_state: r.stock_state,
            ...(r.quantity !== undefined ? { quantity: r.quantity } : {}),
            warnings: [],
          })
        }
      ),
      params
    )
  })
})

describe("attribute properties", () => {
  it("is idempotent and always keeps an original", () => {
    const raw = fc.record({
      name: fc.oneof(
        fc.constantFrom("Gewicht", "Farbe", "Länge", "Höhe", "Maat", "Akku"),
        fc.string({ minLength: 1, maxLength: 12 })
      ),
      value: fc.oneof(
        fc.string({ maxLength: 12 }),
        fc
          .tuple(
            fc.integer({ min: 0, max: 99999 }),
            fc.option(fc.integer({ min: 0, max: 9999 })),
            fc.constantFrom(
              "g",
              "kg",
              "mg",
              "mm",
              "cm",
              "m",
              "ml",
              "l",
              "cl",
              ""
            )
          )
          .map(([a, b, u]) => `${a}${b === null ? "" : "," + b} ${u}`)
      ),
    })
    fc.assert(
      fc.property(
        fc.array(raw, { maxLength: 8 }),
        fc.option(
          fc.constantFrom(
            {
              decimal_separator: "," as const,
              thousands_separator: "." as const,
            },
            {
              decimal_separator: "." as const,
              thousands_separator: "," as const,
            }
          ),
          { nil: undefined }
        ),
        (list, format) => {
          let once
          try {
            once = normaliseAttributes(list, {}, { format }).attributes
          } catch (e) {
            expect(e).toBeInstanceOf(NormaliseError)
            return
          }
          for (const a of once) {
            expect(typeof a.original).toBe("string")
            expect(a.key).toMatch(
              /^(size|colour|material|weight|length|width|height|model|manufacturer|spec:[a-z0-9]+(-[a-z0-9]+)*)$/
            )
            if (a.unit) expect(a.value).toMatch(/^[0-9]+(\.[0-9]{1,3})?$/)
          }
          const twice = normaliseAttributes(
            once.map((a) => ({
              name: a.key,
              value: a.value,
              unit: a.unit,
              original: a.original,
            })),
            {},
            { canonical: true }
          ).attributes
          expect(twice).toEqual(once)
          // canonical re-validation is a fixed point too
          const thrice = normaliseAttributes(
            twice.map((a) => ({
              name: a.key,
              value: a.value,
              unit: a.unit,
              original: a.original,
            })),
            {},
            { canonical: true }
          ).attributes
          expect(thrice).toEqual(twice)
        }
      ),
      params
    )
  })
})
