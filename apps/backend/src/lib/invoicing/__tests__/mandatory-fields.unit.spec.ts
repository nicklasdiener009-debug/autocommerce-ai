import { buildCreditNoteDocument, buildInvoiceDocument } from "../document"
import type { InvoiceDocument, OrderFacts } from "../document"
import { layoutOf } from "../pdf"
import { sellerFromEnv } from "../seller"

/**
 * B175-03: table-driven check of the mandatory invoice content on the
 * text model the PDF prints (layoutOf). Sources are cited per field and are
 * UNVERIFIED (not fetched in this task; cited from memory, to be confirmed
 * by the tax self-review B175-04 / accountant list):
 *  - EU VAT Directive 2006/112/EC Art. 226 (UNVERIFIED)
 *  - NL: Wet OB 1968 art. 35a (UNVERIFIED)
 *  - DE: UStG sec. 14 abs. 4 (UNVERIFIED)
 * Fake seller values by concatenation. Nothing here is tax advice.
 */

const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example " + "Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL" + "000000000" + "B01",
} as NodeJS.ProcessEnv)

const HEAD = {
  number_text: "AC-2026-000042",
  issued_at: "2026-12-14T09:00:00.000Z",
}

function facts(
  country: "NL" | "DE",
  locale: "nl-NL" | "de-DE",
  bp: number
): OrderFacts {
  const unit = 1210
  return {
    display_id: 1750,
    created_at: "2026-12-12T10:00:00.000Z",
    currency_code: "eur",
    locale,
    buyer: {
      name: "Test Customer",
      address_lines: ["Straat 1", "1000 Stad"],
      country_code: country,
    },
    total_minor: unit * 2 + 495,
    items: [
      {
        order_line_id: "ordli_1",
        title: "Widget",
        variant_title: "Blue",
        quantity: 2,
        unit_gross_minor: unit,
        gross_minor: unit * 2,
        rate_bp: bp,
      },
    ],
    shipping: [{ name: "Standard shipping", gross_minor: 495, rate_bp: bp }],
  }
}

const SCENARIOS: { name: string; doc: InvoiceDocument }[] = [
  {
    name: "NL domestic",
    doc: buildInvoiceDocument(facts("NL", "nl-NL", 2100), SELLER),
  },
  {
    name: "DE domestic",
    doc: buildInvoiceDocument(facts("DE", "de-DE", 1900), SELLER),
  },
  // Seller in NL, buyer in DE, destination rate (OSS-ready; no OSS claim here).
  {
    name: "EU cross-border B2C (NL->DE, OSS-ready)",
    doc: buildInvoiceDocument(facts("DE", "de-DE", 1900), SELLER),
  },
]

const text = (rows: string[][]) => rows.flat().join("\n")

type Check = {
  field: string
  source: string
  ok: (d: InvoiceDocument) => boolean
}

const lay = (d: InvoiceDocument) => layoutOf(d, HEAD)

const CHECKS: Check[] = [
  {
    field: "seller name",
    source: "Art. 226(5) (UNVERIFIED)",
    ok: (d) => lay(d).seller.includes(SELLER.name),
  },
  {
    field: "seller address",
    source: "Art. 226(5) (UNVERIFIED)",
    ok: (d) => lay(d).seller.includes("Teststraat 1"),
  },
  {
    field: "seller VAT id",
    source: "Art. 226(3) (UNVERIFIED)",
    ok: (d) => lay(d).seller.some((s) => s.includes(SELLER.vat_id)),
  },
  {
    field: "buyer name and address",
    source: "Art. 226(5) (UNVERIFIED)",
    ok: (d) =>
      lay(d).buyer.includes("Test Customer") &&
      lay(d).buyer.includes("Straat 1"),
  },
  {
    field: "sequential invoice number",
    source: "Art. 226(2) (UNVERIFIED)",
    ok: (d) => text(lay(d).meta).includes(HEAD.number_text),
  },
  {
    field: "date of issue",
    source: "Art. 226(1) (UNVERIFIED)",
    ok: (d) => text(lay(d).meta).includes("2026-12-14"),
  },
  {
    field: "date of supply",
    source: "Art. 226(7) (UNVERIFIED)",
    ok: (d) => text(lay(d).meta).includes("2026-12-12"),
  },
  {
    field: "description of goods",
    source: "Art. 226(6) (UNVERIFIED)",
    ok: (d) => text(lay(d).lines).includes("Widget (Blue)"),
  },
  {
    field: "quantity",
    source: "Art. 226(6) (UNVERIFIED)",
    ok: (d) => lay(d).lines[0][1] === "2",
  },
  {
    field: "unit price (gross, incl. VAT)",
    source: "Art. 226(8) net and gross unit price (UNVERIFIED)",
    ok: (d) => lay(d).lines[0][3].length > 0 && lay(d).lines[0][2].length > 0,
  },
  {
    field: "VAT rate and amount per rate",
    source: "Art. 226(10),(10a) (UNVERIFIED)",
    ok: (d) =>
      lay(d).vatRows.length === d.vat.length &&
      lay(d).vatRows.every((r) => r.every(Boolean)),
  },
  {
    field: "total net, VAT, gross",
    source: "Art. 226(8),(10) (UNVERIFIED)",
    ok: (d) => lay(d).totalRow.length === 4,
  },
  {
    field: "shipping line",
    source: "shipping is part of the supply (UNVERIFIED)",
    ok: (d) => text(lay(d).lines).includes("Standard shipping"),
  },
  {
    field: "currency statement",
    source: "good practice",
    ok: (d) => lay(d).notes[0].includes("EUR"),
  },
]

describe("invoice mandatory content (table-driven)", () => {
  for (const s of SCENARIOS) {
    describe(s.name, () => {
      it.each(CHECKS.map((c) => [c.field, c] as const))("%s", (_f, c) => {
        expect(c.ok(s.doc)).toBe(true)
      })
      it("amounts add up and VAT groups sum to the totals", () => {
        const v = s.doc.vat
        expect(v.reduce((a, g) => a + g.gross_minor, 0)).toBe(s.doc.gross_minor)
        expect(v.reduce((a, g) => a + g.vat_minor, 0)).toBe(s.doc.vat_minor)
        expect(s.doc.net_minor + s.doc.vat_minor).toBe(s.doc.gross_minor)
        expect(s.doc.gross_minor).toBe(1210 * 2 + 495)
      })
    })
  }

  it("cross-border B2C shows the buyer's country (destination rate visible)", () => {
    const l = lay(SCENARIOS[2].doc)
    expect(l.buyer).toContain("DE")
    expect(text(l.vatRows)).toContain("19")
  })
})

describe("credit note mandatory content", () => {
  for (const s of SCENARIOS) {
    it(`${s.name}: references the original and carries its own number`, () => {
      const cn = buildCreditNoteDocument(
        s.doc,
        {
          number_text: "AC-2026-000042",
          issued_at: "2026-12-14T09:00:00.000Z",
        },
        1000,
        undefined,
        undefined,
        "customer return"
      )
      const l = layoutOf(cn, {
        number_text: "AC-CN-2026-000007",
        issued_at: "2026-12-20T09:00:00.000Z",
      })
      const meta = text(l.meta)
      expect(l.title).toMatch(/Creditnota|Rechnungskorrektur/)
      expect(meta).toContain("AC-CN-2026-000007")
      expect(meta).toContain("AC-2026-000042 (2026-12-14)")
      expect(meta).toContain("2026-12-20")
      expect(meta).toContain("customer return")
      expect(l.seller.some((x) => x.includes(SELLER.vat_id))).toBe(true)
      expect(cn.gross_minor).toBe(-1000)
      expect(cn.vat.every((g) => g.vat_minor <= 0)).toBe(true)
    })
  }
})

describe("net unit price (B176-08, display only)", () => {
  // Art. 226 unit price exclusive of VAT (UNVERIFIED, not fetched).
  it("prints gross / (1 + rate) to 4 decimals, per line", () => {
    const nl = lay(SCENARIOS[0].doc)
    expect(nl.head).toContain("Prijs excl. btw")
    expect(nl.lines[0][2]).toMatch(/10,00/)
    const de = lay(SCENARIOS[1].doc)
    expect(de.head).toContain("Preis exkl. MwSt.")
    expect(de.lines[0][2]).toMatch(/10,1681/)
    expect(de.lines[1][2]).toMatch(/4,1597/)
    expect(de.notes.join(" ")).toMatch(/informativ/)
  })

  it("leaves per-rate net, VAT and totals unchanged", () => {
    // Expected values computed independently (exact fractions, half up).
    const nl = SCENARIOS[0].doc
    expect([nl.net_minor, nl.vat_minor, nl.gross_minor]).toEqual([
      2409, 506, 2915,
    ])
    const de = SCENARIOS[1].doc
    expect([de.net_minor, de.vat_minor, de.gross_minor]).toEqual([
      2450, 465, 2915,
    ])
  })
})

describe("payment method", () => {
  // DEC: no payment method line on the invoice.
  it("is not printed", () => {
    expect(text(lay(SCENARIOS[0].doc).meta)).not.toMatch(/stripe|ideal|card/i)
  })
})
