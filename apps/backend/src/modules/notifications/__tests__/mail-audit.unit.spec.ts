/**
 * B179-03: lifecycle mail audit. Every customer mail (order, shipped,
 * delivered, refund, return, privacy) in nl, de and en (fulfilment mails)
 * has a subject, rendered text and html, and no unrendered placeholder
 * (`{{ }}`, `${}`, `undefined`, `[object`, NaN).
 *
 * Seller identity footer and withdrawal info are NOT in the mail templates
 * yet (see reports-0915/B179-03-mail-audit.md). KNOWN_GAPS pins that state:
 * when a template gains the footer or withdrawal text, this test fails and
 * the entry must be removed so the requirement becomes enforced.
 */
import { renderOrderConfirmation } from "../templates"
import { CUSTOMER_TEMPLATES, renderCustomerEmail } from "../templates/customer"
import { FULFILMENT_TEMPLATES, renderFulfilment } from "../templates/fulfilment"

const opts = { envLabel: "TEST", supportContact: "support@example.test" }
const LEAK = /\{\{|\}\}|\$\{|undefined|\[object|NaN|\bnull\b/
const SELLER = /LEGAL_SELLER|Verkäufer|Verkoper|Anbieter|Impressum|KvK|USt-?Id|BTW-?(nummer|id)/i
const WITHDRAWAL = /Widerruf|herroep|withdraw/i

type Out = { subject: string; text: string; html: string }
type Case = { name: string; out: Out }

const cases: Case[] = []
for (const locale of ["nl-NL", "de-DE"] as const) {
  for (const t of CUSTOMER_TEMPLATES) {
    cases.push({
      name: `${t} ${locale}`,
      out: renderCustomerEmail(
        t,
        {
          locale,
          store_name: "Shop",
          display_id: 7,
          currency_code: "eur",
          amount: 12.5,
          carrier: "DHL",
          tracking_url: "https://track.example.test/t1",
          status_url: "https://shop.example.test/o/abc",
          confirm_url: "https://shop.example.test/confirm/xyz",
          reason: "Defect",
          reference: "PR-7",
        },
        opts
      ),
    })
  }
  cases.push({
    name: `order-confirmation ${locale}`,
    out: renderOrderConfirmation(
      {
        locale,
        display_id: 7,
        currency_code: "eur",
        items: [
          { title: "Mok", variant_title: "Blauw", quantity: 2, unit_price: 5, total: 10 },
        ],
        subtotal: 10,
        shipping_total: 4.95,
        tax_total: 2.1,
        total: 14.95,
        status_url: "https://shop.example.test/o/abc",
      },
      opts
    ),
  })
}
for (const locale of ["nl-NL", "de-DE", "en"]) {
  for (const t of Object.values(FULFILMENT_TEMPLATES)) {
    const out = renderFulfilment(
      t,
      {
        locale,
        display_id: 7,
        parcels: [
          {
            carrier_code: "DHL",
            tracking_number: "TRK123",
            tracking_url: "https://track.example.test/t1",
            estimated_delivery: "2026-12-24",
          },
        ],
      },
      opts
    )
    if (out) cases.push({ name: `${t} ${locale}`, out })
  }
}

// Mail kinds that must exist: guards against a template silently dropping out.
const REQUIRED = [
  "order-confirmation",
  "order-shipped",
  "fulfilment-delivered",
  "refund-issued",
  "return-received",
  "privacy-completed",
]

describe("lifecycle mail audit", () => {
  it("covers every lifecycle kind in nl and de", () => {
    for (const k of REQUIRED)
      for (const l of ["nl-NL", "de-DE"])
        expect(cases.some((c) => c.name === `${k} ${l}`)).toBe(true)
  })
  it("fulfilment mails render in en", () => {
    for (const t of Object.values(FULFILMENT_TEMPLATES))
      expect(cases.some((c) => c.name === `${t} en`)).toBe(true)
  })
  it.each(cases.map((c) => [c.name, c.out] as const))(
    "%s has subject, body and no unrendered placeholder",
    (_n, o) => {
      expect(o.subject.trim()).not.toBe("")
      expect(o.text.trim()).not.toBe("")
      expect(o.html.trim()).not.toBe("")
      expect(`${o.subject}\n${o.text}\n${o.html}`).not.toMatch(LEAK)
    }
  )
  // KNOWN_GAPS (B179-03 finding): no seller identity footer, no withdrawal info.
  it("KNOWN GAP: no template carries a seller identity footer yet", () => {
    const withSeller = cases.filter((c) => SELLER.test(c.out.text))
    expect(withSeller.map((c) => c.name)).toEqual([])
  })
  it("KNOWN GAP: no template carries withdrawal info yet", () => {
    const withWithdrawal = cases.filter((c) => WITHDRAWAL.test(c.out.text))
    expect(withWithdrawal.map((c) => c.name)).toEqual([])
  })
})
