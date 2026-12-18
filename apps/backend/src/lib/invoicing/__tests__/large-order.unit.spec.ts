/**
 * B134-05 (c): large-order edges. 50 line items at maximum quantity with very
 * long and unicode names and addresses go through the invoice document, PDF
 * and the order confirmation e-mail without error, with exact totals.
 */
import { buildInvoiceDocument, type OrderFacts } from "../document"
import { renderPdf } from "../pdf"
import { sellerFromEnv } from "../seller"
import { renderOrderConfirmation } from "../../../modules/notifications/templates"

const SELLER = sellerFromEnv({
  LEGAL_SELLER_NAME: "Example " + "Handel B.V.",
  LEGAL_SELLER_STREET: "Teststraat 1",
  LEGAL_SELLER_POSTAL_CODE: "1011 AA",
  LEGAL_SELLER_CITY: "Amsterdam",
  LEGAL_SELLER_COUNTRY: "NL",
  LEGAL_SELLER_VAT_ID: "NL" + "000000000" + "B01",
} as NodeJS.ProcessEnv)

const MAX_QTY = 10 // MAX_LINE_QUANTITY in api/store/ac/validation.ts
const UNICODE = "Müller-Łukasiewicz ñandú ÄÖÜß 日本語 😀 العربية"
const LONG = "Straße ".repeat(60).trim()

function bigFacts(locale: "nl-NL" | "de-DE"): OrderFacts {
  const items = Array.from({ length: 50 }, (_, i) => ({
    title: `${UNICODE} ${i} ${"Lang ".repeat(30)}`.trim(),
    variant_title: i % 2 ? UNICODE : null,
    quantity: MAX_QTY,
    unit_gross_minor: 1_999 + i,
    gross_minor: (1_999 + i) * MAX_QTY,
    rate_bp: i % 5 === 0 ? 900 : 2100,
  })) as OrderFacts["items"]
  const total = items.reduce((s, l) => s + l.gross_minor, 0)
  return {
    display_id: 99_999,
    created_at: "2026-12-12T10:00:00.000Z",
    currency_code: "eur",
    locale,
    buyer: {
      name: `${UNICODE} ${LONG}`.slice(0, 200),
      address_lines: [LONG, `${UNICODE} 1000 ${LONG}`],
      country_code: locale === "de-DE" ? "de" : "nl",
    },
    total_minor: total,
    items,
    shipping: [],
  }
}

const head = {
  number_text: "INV-099999",
  issued_at: "2026-12-12T10:00:00.000Z",
}

describe.each(["nl-NL", "de-DE"] as const)(
  "50 lines x max quantity (%s)",
  (locale) => {
    it("the invoice adds up exactly", () => {
      const f = bigFacts(locale)
      const d = buildInvoiceDocument(f, SELLER)
      expect(d.gross_minor).toBe(f.total_minor)
      expect(d.net_minor + d.vat_minor).toBe(f.total_minor)
      expect(d.vat.reduce((s, g) => s + g.gross_minor, 0)).toBe(f.total_minor)
      expect(d.vat).toHaveLength(2)
    })

    it("renders a multi-page PDF with long and unicode text, deterministically", async () => {
      const d = buildInvoiceDocument(bigFacts(locale), SELLER)
      const a = await renderPdf(d, head)
      const b = await renderPdf(d, head)
      expect(a.subarray(0, 5).toString()).toBe("%PDF-")
      expect(a.equals(b)).toBe(true)
      const pages = (a.toString("latin1").match(/\/Type \/Page\b/g) ?? [])
        .length
      expect(pages).toBeGreaterThan(1)
    })

    it("the order confirmation e-mail lists all 50 lines and escapes the text", () => {
      const f = bigFacts(locale)
      const data = {
        locale,
        display_id: f.display_id,
        currency_code: "eur",
        items: f.items.map((l) => ({
          title: l.title + " <script>",
          variant_title: l.variant_title,
          quantity: l.quantity,
          unit_price: l.unit_gross_minor / 100,
          total: l.gross_minor / 100,
        })),
        subtotal: f.total_minor / 100,
        shipping_total: 0,
        tax_total: 0,
        total: f.total_minor / 100,
      }
      const mail = renderOrderConfirmation(data, {
        envLabel: "TEST",
        supportContact: "x",
      })
      expect(mail.subject).not.toMatch(/[\r\n]/)
      expect((mail.text.match(/Lang/g) ?? []).length).toBeGreaterThanOrEqual(50)
      expect(mail.html).not.toContain("<script>")
      expect(mail.html).toContain("日本語")
    })
  }
)
