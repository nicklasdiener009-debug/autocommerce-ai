/**
 * B132-03 (d): currency rounding on 3-line orders with a percent promotion.
 * Medusa prices each line after the discount in whole cents; the invoice must
 * add up to exactly the order total, with net + VAT = gross in every VAT group.
 * Seeded fast-check: it prints the seed on failure.
 */
import fc from "fast-check"
import { buildInvoiceDocument } from "../document"
import { orderFactsOf } from "../issue"
import { sellerFromEnv } from "../seller"

const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example " + "Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL" + "000000000" + "B01",
} as NodeJS.ProcessEnv)

type L = { cents: number; qty: number; rate: number }

/** Line gross in cents after a percent promo, rounded half up per line. */
const discounted = (l: L, pct: number) =>
  Math.round((l.cents * l.qty * (100 - pct)) / 100)

function orderOf(lines: L[], pct: number, country: "nl" | "de") {
  const grossCents = lines.map((l) => discounted(l, pct))
  return {
    id: "order_b132",
    display_id: 1320,
    created_at: "2026-12-12T10:00:00.000Z",
    locale: country === "de" ? "de-DE" : "nl-NL",
    currency_code: "eur",
    total: grossCents.reduce((a, b) => a + b, 0) / 100,
    items: lines.map((l, k) => ({
      id: `ordli_${k}`,
      title: `Item ${k}`,
      variant_title: null,
      quantity: l.qty,
      total: grossCents[k] / 100,
      tax_lines: [{ rate: l.rate }],
    })),
    shipping_methods: [],
    shipping_address: {
      first_name: "T",
      last_name: "C",
      address_1: "Straat 1",
      postal_code: "1000",
      city: "Stad",
      country_code: country,
    },
  }
}

const lineArb = (rates: number[]) =>
  fc.record({
    cents: fc.integer({ min: 99, max: 25_000 }),
    qty: fc.integer({ min: 1, max: 4 }),
    rate: fc.constantFrom(...rates),
  })

describe("percent promo on three lines", () => {
  it("worked example: 3 x 9.99 at 15 % off in NL (21 %)", () => {
    const l: L = { cents: 999, qty: 1, rate: 21 }
    const d = buildInvoiceDocument(
      orderFactsOf(orderOf([l, l, l], 15, "nl")),
      SELLER
    )
    // each line 8.4915 -> 8.49; order total 25.47
    expect(d.gross_minor).toBe(2547)
    expect(d.vat).toEqual([
      { rate_bp: 2100, net_minor: 2105, vat_minor: 442, gross_minor: 2547 },
    ])
  })

  it.each([
    ["nl", [21, 9]],
    ["de", [19, 7]],
  ] as const)("invoice adds up to the order total (%s)", (country, rates) => {
    fc.assert(
      fc.property(
        fc.array(lineArb([...rates]), { minLength: 3, maxLength: 3 }),
        fc.constantFrom(5, 10, 15, 20, 25, 33, 50),
        (lines, pct) => {
          const o = orderOf(lines, pct, country)
          const d = buildInvoiceDocument(orderFactsOf(o), SELLER)
          const total = Math.round(o.total * 100)
          expect(d.gross_minor).toBe(total)
          expect(d.net_minor + d.vat_minor).toBe(total)
          for (const g of d.vat) {
            expect(g.net_minor + g.vat_minor).toBe(g.gross_minor)
          }
          expect(d.vat.reduce((s, g) => s + g.gross_minor, 0)).toBe(total)
        }
      ),
      { numRuns: 300 }
    )
  })
})
