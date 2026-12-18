/**
 * B111-09: money property tests for invoices and credit notes. Every run is
 * seeded (fast-check prints the seed on failure) and checks, per VAT rate:
 * credit notes never take more gross, net or VAT than the invoice has, each
 * document adds up, and a full credit returns the invoice exactly.
 */
import fc from "fast-check"
import {
  allocateRefund,
  exponentOf,
  splitGross,
  spread,
  toMinor,
} from "../calc"
import {
  buildCreditNoteDocument,
  buildInvoiceDocument,
  remainingGroups,
  returnedByRate,
  type InvoiceDocument,
  type OrderFacts,
} from "../document"
import { orderFactsOf } from "../issue"
import { sellerFromEnv } from "../seller"

const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL000000000B01",
} as NodeJS.ProcessEnv)

const REF = { number_text: "INV-000001", issued_at: "2026-12-11T09:00:00.000Z" }
const RUNS = { numRuns: 300 }

/** Real EU rates in basis points, 0 % included. */
const RATES = [2100, 2000, 1900, 1000, 900, 700, 550, 0]

type Item = OrderFacts["items"][number]

const itemArb = (rate_bp: number, i: number) =>
  fc
    .record({
      quantity: fc.integer({ min: 1, max: 5 }),
      unit: fc.integer({ min: 1, max: 50_000 }),
    })
    .map(({ quantity, unit }): Item => ({
      order_line_id: `l${i}`,
      title: `item ${i}`,
      variant_title: null,
      quantity,
      unit_gross_minor: unit,
      gross_minor: unit * quantity,
      rate_bp,
    }))

/** An invoice with 3+ distinct VAT rates and optional shipping. */
const invoiceArb = fc
  .uniqueArray(fc.constantFrom(...RATES), { minLength: 3, maxLength: 5 })
  .chain((rates) =>
    fc.tuple(
      fc.tuple(...rates.map((r, i) => itemArb(r, i))),
      fc.option(fc.integer({ min: 1, max: 2_000 }), { nil: undefined }),
      fc.constantFrom(...rates)
    )
  )
  .map(([items, ship, shipRate]) => {
    const shipping = ship
      ? [{ name: "Verzending", gross_minor: ship, rate_bp: shipRate }]
      : []
    const total =
      items.reduce((s, i) => s + i.gross_minor, 0) +
      shipping.reduce((s, x) => s + x.gross_minor, 0)
    return buildInvoiceDocument(
      {
        display_id: 1,
        created_at: "2026-12-10T10:00:00.000Z",
        currency_code: "eur",
        locale: "nl-NL",
        buyer: {
          name: "Koper",
          address_lines: ["Straat 1"],
          country_code: "nl",
        },
        total_minor: total,
        items,
        shipping,
      },
      SELLER
    )
  })

/** Refund amounts as fractions of what is left, so sequences end in a mix of partials and a full remainder. */
const stepsArb = fc.array(fc.double({ min: 0.0001, max: 1, noNaN: true }), {
  minLength: 1,
  maxLength: 12,
})

function credited(inv: InvoiceDocument, credits: InvoiceDocument[]) {
  return inv.vat.map((g) => {
    const xs = credits
      .flatMap((c) => c.vat)
      .filter((x) => x.rate_bp === g.rate_bp)
    return {
      rate_bp: g.rate_bp,
      gross: 0 - xs.reduce((s, x) => s + x.gross_minor, 0),
      net: 0 - xs.reduce((s, x) => s + x.net_minor, 0),
      vat: 0 - xs.reduce((s, x) => s + x.vat_minor, 0),
    }
  })
}

/** Each document adds up and every group's VAT has the gross's sign and is no larger. */
function assertDocument(d: InvoiceDocument) {
  for (const g of d.vat) {
    expect(g.net_minor + g.vat_minor).toBe(g.gross_minor)
    const sign = Math.sign(g.gross_minor)
    expect(Math.sign(g.vat_minor) === sign || g.vat_minor === 0).toBe(true)
    expect(Math.sign(g.net_minor) === sign || g.net_minor === 0).toBe(true)
    expect(Math.abs(g.vat_minor)).toBeLessThanOrEqual(Math.abs(g.gross_minor))
    // Never more than 1 cent away from the exact VAT of its own gross.
    expect(
      Math.abs(g.vat_minor - splitGross(g.gross_minor, g.rate_bp).vat_minor)
    ).toBeLessThanOrEqual(1)
  }
  expect(d.vat.reduce((s, g) => s + g.gross_minor, 0)).toBe(d.gross_minor)
  expect(d.vat.reduce((s, g) => s + g.net_minor, 0)).toBe(d.net_minor)
  expect(d.vat.reduce((s, g) => s + g.vat_minor, 0)).toBe(d.vat_minor)
  expect(d.net_minor + d.vat_minor).toBe(d.gross_minor)
}

/** Sum of credit notes <= invoice, per rate, for gross, net and VAT. */
function assertWithinInvoice(inv: InvoiceDocument, credits: InvoiceDocument[]) {
  const c = credited(inv, credits)
  inv.vat.forEach((g, i) => {
    expect(c[i].gross).toBeGreaterThanOrEqual(0)
    expect(c[i].gross).toBeLessThanOrEqual(g.gross_minor)
    expect(c[i].net).toBeGreaterThanOrEqual(0)
    expect(c[i].net).toBeLessThanOrEqual(g.net_minor)
    expect(c[i].vat).toBeGreaterThanOrEqual(0)
    expect(c[i].vat).toBeLessThanOrEqual(g.vat_minor)
  })
}

function runCredits(
  inv: InvoiceDocument,
  steps: number[],
  returnedLines = false
) {
  const credits: InvoiceDocument[] = []
  for (const f of steps) {
    const rem = remainingGroups(inv, credits)
    const left = rem.reduce((s, g) => s + g.gross_minor, 0)
    if (left === 0) break
    const amount = Math.max(1, Math.min(left, Math.round(left * f)))
    const returned = returnedLines
      ? returnedByRate(inv, [{ order_line_id: "l0", quantity: 1 }])
      : []
    const cn = buildCreditNoteDocument(inv, REF, amount, rem, returned)
    expect(-cn.gross_minor).toBe(amount)
    assertDocument(cn)
    credits.push(cn)
    assertWithinInvoice(inv, credits)
  }
  return credits
}

describe("invoice rounding per rate (property)", () => {
  it("each rate group is split once, adds up and is within half a cent of exact VAT", () => {
    fc.assert(
      fc.property(invoiceArb, (inv) => {
        expect(inv.vat.length).toBeGreaterThanOrEqual(3)
        assertDocument(inv)
        for (const g of inv.vat) {
          const lines = inv.lines.filter((l) => l.rate_bp === g.rate_bp)
          expect(lines.reduce((s, l) => s + l.gross_minor, 0)).toBe(
            g.gross_minor
          )
          // |vat - gross * r / (1 + r)| <= 0.5 cent, in integers.
          const exact2 = (2 * g.gross_minor * g.rate_bp) / (10000 + g.rate_bp)
          expect(Math.abs(2 * g.vat_minor - exact2)).toBeLessThanOrEqual(
            1 + 1e-9
          )
        }
      }),
      RUNS
    )
  })
})

describe("credit notes against an invoice (property)", () => {
  it("partial then partial: every prefix stays within the invoice per rate", () => {
    fc.assert(
      fc.property(
        invoiceArb,
        stepsArb,
        (inv, steps) => void runCredits(inv, steps)
      ),
      RUNS
    )
  })

  it("many small partials never drift: credited net and VAT stay within the invoice", () => {
    fc.assert(
      fc.property(invoiceArb, fc.integer({ min: 1, max: 40 }), (inv, cents) => {
        const credits: InvoiceDocument[] = []
        for (let i = 0; i < 200; i++) {
          const rem = remainingGroups(inv, credits)
          const left = rem.reduce((s, g) => s + g.gross_minor, 0)
          if (left === 0) break
          const cn = buildCreditNoteDocument(
            inv,
            REF,
            Math.min(cents, left),
            rem
          )
          assertDocument(cn)
          credits.push(cn)
          assertWithinInvoice(inv, credits)
        }
      }),
      { numRuns: 60 }
    )
  })

  it("returned-line refunds stay within the invoice too", () => {
    fc.assert(
      fc.property(
        invoiceArb,
        stepsArb,
        (inv, steps) => void runCredits(inv, steps, true)
      ),
      { numRuns: 100 }
    )
  })

  it("full credit (after any partials) returns the invoice exactly per rate, then refuses more", () => {
    fc.assert(
      fc.property(
        invoiceArb,
        stepsArb,
        fc.integer({ min: 1, max: 1_000_000 }),
        (inv, steps, extra) => {
          const credits = runCredits(inv, steps)
          const rem = remainingGroups(inv, credits)
          const left = rem.reduce((s, g) => s + g.gross_minor, 0)
          if (left > 0)
            credits.push(buildCreditNoteDocument(inv, REF, left, rem))
          const c = credited(inv, credits)
          inv.vat.forEach((g, i) => {
            expect(c[i]).toEqual({
              rate_bp: g.rate_bp,
              gross: g.gross_minor,
              net: g.net_minor,
              vat: g.vat_minor,
            })
          })
          const after = remainingGroups(inv, credits)
          expect(
            after.every(
              (g) =>
                g.gross_minor === 0 && g.vat_minor === 0 && g.net_minor === 0
            )
          ).toBe(true)
          // Credit after full refund: refused, whatever the amount.
          expect(() => buildCreditNoteDocument(inv, REF, extra, after)).toThrow(
            /exceed/
          )
        }
      ),
      RUNS
    )
  })

  it("a refund above what is left is refused and changes nothing", () => {
    fc.assert(
      fc.property(
        invoiceArb,
        stepsArb,
        fc.integer({ min: 1, max: 1_000 }),
        (inv, steps, over) => {
          const credits = runCredits(inv, steps.slice(0, 2))
          const rem = remainingGroups(inv, credits)
          const left = rem.reduce((s, g) => s + g.gross_minor, 0)
          expect(() =>
            buildCreditNoteDocument(inv, REF, left + over, rem)
          ).toThrow(/exceed/)
          expect(() => buildCreditNoteDocument(inv, REF, 0, rem)).toThrow(
            /exceed/
          )
        }
      ),
      RUNS
    )
  })
})

describe("partial credit drift (B111-09 regression)", () => {
  it("121 one-cent credits on a 1.21 invoice at 21 % never credit more net than 1.00", () => {
    const inv = buildInvoiceDocument(
      {
        display_id: 1,
        created_at: "2026-12-10T10:00:00.000Z",
        currency_code: "eur",
        locale: "nl-NL",
        buyer: {
          name: "Koper",
          address_lines: ["Straat 1"],
          country_code: "nl",
        },
        total_minor: 121,
        items: [
          {
            title: "A",
            variant_title: null,
            quantity: 1,
            unit_gross_minor: 121,
            gross_minor: 121,
            rate_bp: 2100,
          },
        ],
        shipping: [],
      },
      SELLER
    )
    expect(inv.vat[0]).toMatchObject({ net_minor: 100, vat_minor: 21 })
    const credits: InvoiceDocument[] = []
    for (let i = 0; i < 121; i++) {
      credits.push(
        buildCreditNoteDocument(inv, REF, 1, remainingGroups(inv, credits))
      )
      assertWithinInvoice(inv, credits)
    }
    // Before the fix: 120 credits of net 1 / VAT 0 (net 120 > 100), then a
    // last credit of gross 1 with net +20 and VAT -21.
    for (const c of credits) assertDocument(c)
    expect(credited(inv, credits)[0]).toEqual({
      rate_bp: 2100,
      gross: 121,
      net: 100,
      vat: 21,
    })
  })
})

describe("allocation arithmetic (property)", () => {
  it("spread is exact and capped, also for amounts above 2^53 / capacity", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 5_000_000_000 }), {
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

  it("allocateRefund credits preferred rates first, up to the refund", () => {
    fc.assert(
      fc.property(
        invoiceArb,
        fc.double({ min: 0.0001, max: 1, noNaN: true }),
        (inv, f) => {
          const refund = Math.max(1, Math.round(inv.gross_minor * f))
          const pref = inv.vat[0]
          const parts = allocateRefund(inv.vat, refund, [
            { rate_bp: pref.rate_bp, gross_minor: pref.gross_minor },
          ])
          expect(parts[0].gross_minor).toBe(Math.min(refund, pref.gross_minor))
        }
      ),
      RUNS
    )
  })
})

describe("other currency (property)", () => {
  it("only EUR is accepted: any other code is refused before any amount is used", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "usd",
          "gbp",
          "jpy",
          "chf",
          "sek",
          "pln",
          "dkk",
          "xxx",
          ""
        ),
        fc.integer({ min: 0, max: 1_000_000 }),
        (code, minor) => {
          expect(() => exponentOf(code)).toThrow(/not supported/)
          expect(() => toMinor(minor / 100, code)).toThrow(/not supported/)
          expect(() =>
            orderFactsOf({
              id: "o1",
              display_id: 1,
              currency_code: code,
              total: minor / 100,
              items: [],
            })
          ).toThrow(expect.objectContaining({ code: "currency_unsupported" }))
        }
      ),
      { numRuns: 50 }
    )
  })

  it("EUR major units convert to exact minor units", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000_000 }), (minor) => {
        expect(toMinor(minor / 100)).toBe(minor)
        expect(toMinor((minor / 100).toFixed(2))).toBe(minor)
      }),
      RUNS
    )
  })
})
