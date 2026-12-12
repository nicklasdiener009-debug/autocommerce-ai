import { InvoiceError, buildInvoiceDocument } from "../document"
import { orderFactsOf } from "../issue"
import { COPY } from "../pdf"
import { sellerFromEnv } from "../seller"
import { TEST_MARKETS } from "../../markets/definitions"
import { MARKETS } from "../../../scripts/seed-demo"

/**
 * B119-04: VAT on invoices for the configured markets (NL, DE; D-014,
 * D-021 test configuration). Asserts current behaviour only: the invoice
 * takes each line's rate from Medusa's tax lines, which follow the
 * destination region. Whether that is the correct tax treatment for the
 * seller (OSS registration, EUR 10,000 threshold) is an accountant
 * question listed in the B119-04 report; nothing here is tax advice.
 * Expected net/VAT values were computed independently (exact fractions,
 * net rounded half up).
 */

// Fake seller in NL, values by concatenation.
const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example " + "Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL" + "000000000" + "B01",
} as NodeJS.ProcessEnv)

type Line = { total: number; rate?: number | null; qty?: number }

function order(
  country: "nl" | "de" | string,
  items: Line[],
  shipping: Line[] = []
) {
  const tl = (r?: number | null) => (r == null ? [] : [{ rate: r }])
  const total =
    items.reduce((s, i) => s + i.total, 0) +
    shipping.reduce((s, m) => s + m.total, 0)
  return {
    id: "order_b119",
    display_id: 1190,
    created_at: "2026-12-12T10:00:00.000Z",
    locale: country === "de" ? "de-DE" : "nl-NL",
    currency_code: "eur",
    total: Math.round(total * 100) / 100,
    items: items.map((i, k) => ({
      id: `ordli_${k}`,
      title: `Item ${k}`,
      variant_title: null,
      quantity: i.qty ?? 1,
      total: i.total,
      tax_lines: tl(i.rate),
    })),
    shipping_methods: shipping.map((m) => ({
      name: "Standard",
      total: m.total,
      tax_lines: tl(m.rate),
    })),
    shipping_address: {
      first_name: "Test",
      last_name: "Customer",
      address_1: "Straat 1",
      postal_code: "1000",
      city: "Stad",
      country_code: country,
    },
  }
}

const invoice = (o: unknown) => buildInvoiceDocument(orderFactsOf(o), SELLER)

describe("configured markets: rates agree everywhere they are configured", () => {
  it("seed tax regions and market definitions name the same rate per country", () => {
    expect(MARKETS.map((m) => m.country).sort()).toEqual(
      Object.keys(TEST_MARKETS).sort()
    )
    for (const m of MARKETS) {
      const ref = TEST_MARKETS[m.country].tax_config_ref
      const bp = Number(/-(\d+)bp$/.exec(ref)?.[1])
      expect(bp).toBe(m.vat * 100)
    }
  })

  it("the configured rates are NL 21 % and DE 19 % (D-021 test configuration)", () => {
    const byCountry = Object.fromEntries(MARKETS.map((m) => [m.country, m.vat]))
    expect(byCountry).toEqual({ nl: 21, de: 19 })
  })
})

describe("NL market (21 %)", () => {
  it("item and flat shipping D-045 (EUR 4.95) are both split at 21 %", () => {
    const d = invoice(
      order("nl", [{ total: 29.99, rate: 21 }], [{ total: 4.95, rate: 21 }])
    )
    expect(d.vat).toEqual([
      {
        rate_bp: 2100,
        net_minor: 2479 + 409,
        vat_minor: 520 + 86,
        gross_minor: 3494,
      },
    ])
    expect(d.net_minor + d.vat_minor).toBe(d.gross_minor)
    expect(d.gross_minor).toBe(3494)
  })

  it("an order over the free-shipping threshold has no shipping line and no 0 % group", () => {
    const d = invoice(
      order(
        "nl",
        [{ total: 59.98, rate: 21, qty: 2 }],
        [{ total: 0, rate: 21 }]
      )
    )
    expect(d.lines.filter((l) => l.kind === "shipping")).toHaveLength(0)
    expect(d.vat).toEqual([
      { rate_bp: 2100, net_minor: 4957, vat_minor: 1041, gross_minor: 5998 },
    ])
  })
})

describe("DE market (19 %), cross-border from an NL seller", () => {
  it("uses the destination rate from Medusa's tax lines, not the seller's country", () => {
    expect(SELLER.country).toBe("NL")
    const d = invoice(
      order("de", [{ total: 29.99, rate: 19 }], [{ total: 5.95, rate: 19 }])
    )
    expect(d.vat).toEqual([
      {
        rate_bp: 1900,
        net_minor: 2520 + 500,
        vat_minor: 479 + 95,
        gross_minor: 3594,
      },
    ])
    expect(d.buyer.country_code).toBe("de")
    expect(d.locale).toBe("de-DE")
  })

  it("the same gross gives a different net in NL and DE (price incl. VAT is fixed, VAT is not)", () => {
    const nl = invoice(order("nl", [{ total: 59.98, rate: 21 }]))
    const de = invoice(order("de", [{ total: 59.98, rate: 19 }]))
    expect(nl.gross_minor).toBe(de.gross_minor)
    expect(nl.net_minor).toBe(4957)
    expect(de.net_minor).toBe(5040)
  })
})

describe("shipping VAT and mixed rates (current behaviour, see report G3)", () => {
  it("shipping takes its own tax line's rate; with a reduced-rate item it is not split by value", () => {
    const d = invoice(
      order(
        "nl",
        [
          { total: 15.0, rate: 9 },
          { total: 29.99, rate: 21 },
        ],
        [{ total: 4.95, rate: 21 }]
      )
    )
    expect(d.vat).toEqual(
      expect.arrayContaining([
        { rate_bp: 900, net_minor: 1376, vat_minor: 124, gross_minor: 1500 },
        {
          rate_bp: 2100,
          net_minor: 2479 + 409,
          vat_minor: 520 + 86,
          gross_minor: 3494,
        },
      ])
    )
    expect(d.vat).toHaveLength(2)
  })

  it("charged shipping without a tax line is refused, never a silent 0 %", () => {
    let err: unknown
    try {
      invoice(order("de", [{ total: 29.99, rate: 19 }], [{ total: 5.95 }]))
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(InvoiceError)
    expect((err as InvoiceError).code).toBe("missing_tax_line")
  })

  it("an item without a tax line is refused", () => {
    expect(() => invoice(order("nl", [{ total: 10 }]))).toThrow(/no tax line/)
  })
})

describe("B2C only: no reverse charge", () => {
  it("a company buyer still gets the destination VAT; the invoice has no buyer VAT ID or reverse-charge wording", () => {
    const o = order("de", [{ total: 29.99, rate: 19 }])
    ;(o.shipping_address as Record<string, unknown>).company = "Firma GmbH"
    const d = invoice(o)
    expect(d.vat_minor).toBe(479)
    expect(Object.keys(d.buyer).sort()).toEqual([
      "address_lines",
      "country_code",
      "name",
    ])
    const copy = JSON.stringify(
      Object.values(COPY).map((c) =>
        Object.fromEntries(
          Object.entries(c).map(([k, v]) => [
            k,
            typeof v === "function" ? v("EUR") : v,
          ])
        )
      )
    )
    expect(copy).not.toMatch(
      /reverse|verlegd|Steuerschuldnerschaft|13b|intracommunautair|innergemeinschaftlich/i
    )
  })
})

describe("non-configured destination (current behaviour, see report G4)", () => {
  it("an order to another EU country is invoiced at whatever rate Medusa's tax line carries; there is no market check", () => {
    const d = invoice(order("be", [{ total: 29.99, rate: 21 }]))
    expect(d.buyer.country_code).toBe("be")
    expect(d.vat[0].rate_bp).toBe(2100)
  })
})

describe("B132-03: DE reduced rate and business buyer with a VAT ID", () => {
  it("DE 7 % book and 19 % item are split per rate; totals add up", () => {
    const d = invoice(
      order("de", [
        { total: 10.7, rate: 7 },
        { total: 29.99, rate: 19 },
      ])
    )
    expect(d.vat).toEqual(
      expect.arrayContaining([
        { rate_bp: 700, net_minor: 1000, vat_minor: 70, gross_minor: 1070 },
        { rate_bp: 1900, net_minor: 2520, vat_minor: 479, gross_minor: 2999 },
      ])
    )
    expect(d.vat).toHaveLength(2)
    expect(d.vat_minor).toBe(549)
    expect(d.gross_minor).toBe(4069)
  })

  it("a VAT ID given by a business buyer is not used: destination VAT stays, the ID is not printed", () => {
    const o = order("nl", [{ total: 24.2, rate: 21 }])
    Object.assign(o.shipping_address, {
      company: "Bedrijf B.V.",
      metadata: { vat_id: "NL" + "999999999" + "B01" },
    })
    const d = invoice(o)
    expect(d.vat_minor).toBe(420)
    expect(JSON.stringify(d)).not.toContain("999999999")
  })
})
