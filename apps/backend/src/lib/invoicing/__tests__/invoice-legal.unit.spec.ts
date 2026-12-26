import zlib from "zlib"
import {
  buildCreditNoteDocument,
  buildInvoiceDocument,
  remainingGroups,
} from "../document"
import type { OrderFacts } from "../document"
import { layoutOf, pdfSafe, renderPdf } from "../pdf"
import { sellerFromEnv } from "../seller"

const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL000000000B01",
  LEGAL_SELLER_REGISTRATION: "KvK 12345678",
} as NodeJS.ProcessEnv)

const facts = (over: Partial<OrderFacts> = {}): OrderFacts => ({
  display_id: 42,
  created_at: "2026-12-10T10:00:00.000Z",
  currency_code: "eur",
  locale: "nl-NL",
  buyer: {
    name: "Test Koper",
    address_lines: ["Straat 2", "3011 AB Rotterdam"],
    country_code: "nl",
  },
  total_minor: 12_100 + 995 + 1_090,
  items: [
    {
      title: "Mok",
      variant_title: "Wit",
      quantity: 2,
      unit_gross_minor: 6_050,
      gross_minor: 12_100,
      rate_bp: 2100,
    },
    {
      title: "Boek",
      variant_title: null,
      quantity: 1,
      unit_gross_minor: 1_090,
      gross_minor: 1_090,
      rate_bp: 900,
    },
  ],
  shipping: [{ name: "Verzending", gross_minor: 995, rate_bp: 2100 }],
  ...over,
})

const head = {
  number_text: "INV-000001",
  issued_at: "2026-12-11T09:00:00.000Z",
}

/** Text layer of a pdfkit PDF (standard fonts: hex strings in TJ, WinAnsi). */
export function pdfText(pdf: Buffer): string[] {
  const s = pdf.toString("latin1")
  const streams: string[] = []
  for (const m of s.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      streams.push(
        zlib.inflateSync(Buffer.from(m[1], "latin1")).toString("latin1")
      )
    } catch {
      /* not a content stream */
    }
  }
  const win = (b: Buffer) => b.toString("latin1").replace(/\u0080/g, "€")
  return [...streams.join("\n").matchAll(/\[(.*?)\] TJ/g)].map((m) =>
    [...m[1].matchAll(/<([0-9a-f]*)>/g)]
      .map((x) => win(Buffer.from(x[1], "hex")))
      .join("")
      .replace(/ /g, " ")
  )
}

describe("invoice legal fields and PDF text layer (B140-01)", () => {
  for (const locale of ["nl-NL", "de-DE"] as const) {
    it(`${locale}: PDF text layer carries number, dates, seller, VAT id, buyer, rates, totals`, async () => {
      const inv = buildInvoiceDocument(facts({ locale }), SELLER)
      const text = pdfText(await renderPdf(inv, head)).join("\n")
      for (const must of [
        "INV-000001",
        "2026-12-11",
        "2026-12-10",
        "#42",
        "Example Handel B.V.",
        "Teststraat 1",
        "1011 AA Amsterdam",
        "NL000000000B01",
        "KvK 12345678",
        "Test Koper",
        "21 %",
        "9 %",
        "€",
      ])
        expect(text).toContain(must)
      expect(text).toContain(
        locale === "nl-NL"
          ? "btw-nummer: NL000000000B01"
          : "USt-IdNr.: NL000000000B01"
      )
      expect(pdfText(await renderPdf(inv, head))).toMatchSnapshot()
    })

    it(`${locale}: a credit note names the invoice, is negative and equals the refund to the cent`, async () => {
      const inv = buildInvoiceDocument(facts({ locale }), SELLER)
      const cn = buildCreditNoteDocument(
        inv,
        { number_text: "INV-000001", issued_at: head.issued_at },
        5_000
      )
      expect(cn.gross_minor).toBe(-5_000)
      expect(cn.net_minor + cn.vat_minor).toBe(cn.gross_minor)
      expect(cn.seller).toEqual(inv.seller)
      expect(cn.buyer).toEqual(inv.buyer)
      const text = pdfText(
        await renderPdf(cn, {
          number_text: "CN-000001",
          issued_at: "2026-12-12T09:00:00.000Z",
        })
      ).join("\n")
      expect(text).toContain("CN-000001")
      expect(text).toContain("INV-000001 (2026-12-11)")
      expect(text).toContain(
        locale === "nl-NL" ? "Creditnota" : "Rechnungskorrektur"
      )
      // B162-05: "Gutschrift" is the German VAT term for self-billing.
      expect(text).not.toContain("Gutschrift")
      expect(text).toContain("NL000000000B01")
      expect(
        pdfText(
          await renderPdf(cn, {
            number_text: "CN-000001",
            issued_at: "2026-12-12T09:00:00.000Z",
          })
        )
      ).toMatchSnapshot()
    })
  }

  it("every credit note of an invoice together equals the invoice, per rate, to the cent", () => {
    const inv = buildInvoiceDocument(facts(), SELLER)
    const refunds = [1, 333, 4_999, 2_000]
    const rest = inv.gross_minor - refunds.reduce((a, b) => a + b, 0)
    const notes = [] as ReturnType<typeof buildCreditNoteDocument>[]
    for (const r of [...refunds, rest]) {
      notes.push(
        buildCreditNoteDocument(
          inv,
          { number_text: "INV-000001", issued_at: head.issued_at },
          r,
          remainingGroups(inv, notes)
        )
      )
    }
    expect(notes.reduce((s, n) => s + n.gross_minor, 0)).toBe(-inv.gross_minor)
    expect(notes.reduce((s, n) => s + n.vat_minor, 0)).toBe(-inv.vat_minor)
    expect(notes.reduce((s, n) => s + n.net_minor, 0)).toBe(-inv.net_minor)
  })

  it("buyers with letters outside WinAnsi (Polish, Czech, Greek) stay readable in the PDF", async () => {
    const inv = buildInvoiceDocument(
      facts({
        locale: "de-DE",
        buyer: {
          name: "Łukasz Wiśniewski",
          address_lines: ["ul. Świętokrzyska 1", "Řepy"],
          country_code: "pl",
        },
      }),
      SELLER
    )
    const text = pdfText(await renderPdf(inv, head)).join("\n")
    expect(text).toContain("Lukasz Wisniewski")
    expect(text).toContain("ul. Swietokrzyska 1")
    expect(text).toContain("Repy")
    expect(pdfSafe("Ünal Åse ß € ž Ж")).toBe("Ünal Åse ß € ž ?")
    // the stored document keeps the original spelling
    expect(inv.buyer.name).toBe("Łukasz Wiśniewski")
    expect(layoutOf(inv, head).buyer[0]).toBe("Łukasz Wiśniewski")
  })

  it("is B2C only: no reverse-charge or buyer VAT id wording (D-016, B119-04 G6 stays with the accountant)", async () => {
    const text = pdfText(
      await renderPdf(buildInvoiceDocument(facts(), SELLER), head)
    ).join("\n")
    expect(text).not.toMatch(/reverse|verlegd|Steuerschuldner|intracom|OSS/i)
  })
})
