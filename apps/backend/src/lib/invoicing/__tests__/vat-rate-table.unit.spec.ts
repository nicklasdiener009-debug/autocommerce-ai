import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { buildInvoiceDocument, InvoiceError } from "../document"
import { orderFactsOf } from "../issue"
import { COPY, ratePct } from "../pdf"
import { sellerFromEnv } from "../seller"
import { TEST_MARKETS } from "../../markets/definitions"
import { SHIPPING_RATES } from "../../markets/shipping"
import { MARKET_LOCALE } from "../../checkout/constants"
import { MARKETS } from "../../../scripts/seed-demo"

/** B183-03: docs/operations/vat-rate-table.md agrees with the code, per enabled market. */

const doc = readFileSync(
  resolve(__dirname, "../../../../../../docs/operations/vat-rate-table.md"),
  "utf8"
)
const rows = doc
  .split("<!-- vat-table:start -->")[1]
  .split("<!-- vat-table:end -->")[0]
  .split("\n")
  .filter((l) => /^\| (nl|de) /.test(l))
  .map((l) => l.split("|").map((c) => c.trim()))

const WORDING: Record<string, string[]> = {
  nl: ["btw", "btw-nummer"],
  de: ["MwSt.", "USt-IdNr."],
}
const LOCALE: Record<string, "nl-NL" | "de-DE"> = { nl: "nl-NL", de: "de-DE" }

const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example " + "Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL" + "000000000" + "B01",
} as NodeJS.ProcessEnv)

function order(country: string, rate: number | null) {
  return {
    id: "order_b183",
    display_id: 1830,
    created_at: "2026-12-19T10:00:00.000Z",
    locale: LOCALE[country] ?? "fr-FR",
    currency_code: "eur",
    total: 10,
    items: [
      {
        id: "ordli_0",
        title: "Item",
        variant_title: null,
        quantity: 1,
        total: 10,
        tax_lines: rate == null ? [] : [{ rate }],
      },
    ],
    shipping_methods: [],
    shipping_address: {
      first_name: "A",
      last_name: "B",
      address_1: "Straat 1",
      postal_code: "1011 AA",
      city: "X",
      country_code: country,
    },
  }
}

describe("VAT rate table (B183-03)", () => {
  it("lists exactly the enabled markets", () => {
    const listed = rows.map((r) => r[1]).sort()
    const enabled = MARKETS.map((m) => m.country).sort()
    expect(listed).toEqual(enabled)
    expect(Object.keys(TEST_MARKETS).sort()).toEqual(enabled)
    expect(Object.keys(MARKET_LOCALE).sort()).toEqual(enabled)
    expect(Object.keys(SHIPPING_RATES).sort()).toEqual(enabled)
  })

  for (const m of MARKETS) {
    describe(`market ${m.country}`, () => {
      const row = () => rows.find((r) => r[1] === m.country)!

      it("documented standard rate = seed rate = market definition ref", () => {
        expect(row()[2]).toBe(`${m.vat} %`)
        expect(TEST_MARKETS[m.country].tax_config_ref).toMatch(
          new RegExp(`-${m.vat * 100}bp$`)
        )
      })

      it("invoice splits at the documented rate and prints the documented wording", () => {
        const d = buildInvoiceDocument(
          orderFactsOf(order(m.country, m.vat)),
          SELLER
        )
        expect(d.vat.map((g) => g.rate_bp)).toEqual([m.vat * 100])
        const copy = COPY[LOCALE[m.country]]
        for (const w of WORDING[m.country]) {
          expect(row()[4]).toContain(w)
        }
        expect(copy.vat).toBe(WORDING[m.country][0])
        expect(copy.vatId).toBe(WORDING[m.country][1])
        expect(ratePct(m.vat * 100, LOCALE[m.country])).toContain(String(m.vat))
      })

      it("the documented market is labelled test configuration", () => {
        expect(row()[6]).toContain("TEST CONFIGURATION")
        expect(TEST_MARKETS[m.country].configuration).toBe("test")
      })
    })
  }

  it("a market without an enabled rate cannot get an invoice (no silent 0 %)", () => {
    expect(MARKET_LOCALE["fr"]).toBeUndefined()
    expect(() =>
      buildInvoiceDocument(orderFactsOf(order("fr", null)), SELLER)
    ).toThrow(InvoiceError)
  })

  it("the doc names residual risks and marks unfetched sources UNVERIFIED", () => {
    expect(doc).toContain("## Residual risks")
    expect(doc.match(/UNVERIFIED/g)!.length).toBeGreaterThanOrEqual(rows.length)
  })
})
