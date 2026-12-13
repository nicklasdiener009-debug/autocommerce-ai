import { readFileSync } from "node:fs"
import { join } from "node:path"
import { renderOrderConfirmation } from "../templates"
import { CUSTOMER_TEMPLATES, renderCustomerEmail } from "../templates/customer"
import { renderAck } from "../../../lib/support-intake/templates"

/**
 * AG-013-13: nl/de customer copy must be complete, not English, and use one
 * form of address (du / je). See docs/org/reports/PROMPT-009-015/AG-013-13-nl-de-copy.md
 * for the places to change if the owner picks Sie.
 */
const opts = { envLabel: "TEST", supportContact: "support@example.test" }
const EN =
  /\b(the|and|your|please|order|payment|refund|return|shipped|cancelled|thank|you|we have|hello)\b/i
const DE_FORMAL = /\b(Sie|Ihr|Ihre|Ihren|Ihrem|Ihrer|Ihnen|Ihres)\b/
const NL_FORMAL = /\b(u|uw)\b/i

const order = (locale: "nl-NL" | "de-DE") => ({
  locale,
  display_id: 42,
  currency_code: "eur",
  items: [
    { title: "Mok", variant_title: null, quantity: 1, unit_price: 5, total: 5 },
  ],
  subtotal: 5,
  shipping_total: 0,
  tax_total: 1,
  total: 5,
})

function all(locale: "nl-NL" | "de-DE"): Record<string, string> {
  const out: Record<string, string> = {}
  for (const t of CUSTOMER_TEMPLATES) {
    const r = renderCustomerEmail(
      t,
      {
        locale,
        store_name: "Shop",
        display_id: 7,
        currency_code: "eur",
        amount: 9.5,
        carrier: "DHL",
        tracking_url: "https://example.test/t",
        reason: null,
        confirm_url: "https://example.test/c",
        reference: "REF1",
      },
      opts
    )
    out[`customer:${t}`] = `${r.subject}\n${r.text}`
  }
  const o = renderOrderConfirmation(order(locale) as never, opts)
  out["order-confirmation"] = `${o.subject}\n${o.text}`
  for (const kind of ["question", "privacy_request"] as const) {
    const a = renderAck(
      { locale, kind, reference: "R-1", due_date: "2026-12-31" },
      opts
    )
    out[`ack:${kind}`] = `${a.subject}\n${a.text}`
  }
  return out
}

describe("nl/de e-mail copy", () => {
  const nl = all("nl-NL")
  const de = all("de-DE")

  it("has the same templates in both languages, none empty", () => {
    expect(Object.keys(de)).toEqual(Object.keys(nl))
    for (const [k, v] of [...Object.entries(nl), ...Object.entries(de)]) {
      expect(v.trim().length).toBeGreaterThan(20)
    }
  })

  it("is not English and nl and de differ", () => {
    for (const k of Object.keys(nl)) {
      // strip the placeholder env label and contact before checking
      const strip = (s: string) =>
        s.replace(/support@example\.test|\[TEST\]/g, "")
      expect(EN.test(strip(nl[k]))).toBe(false)
      expect(EN.test(strip(de[k]))).toBe(false)
      expect(nl[k]).not.toBe(de[k])
    }
  })

  it("de uses du everywhere, nl uses je (no Sie / u)", () => {
    for (const [k, v] of Object.entries(de))
      expect(DE_FORMAL.test(v)).toBe(false)
    for (const [k, v] of Object.entries(nl))
      expect(NL_FORMAL.test(v)).toBe(false)
  })

  it("keeps to the nl/de glossary (docs/glossary-nl-de.md, B146-02)", () => {
    const forbidden = JSON.parse(
      readFileSync(
        join(__dirname, "../../../../../../docs/glossary-forbidden.json"),
        "utf8"
      )
    ) as Record<string, Record<string, string>>
    const hits: string[] = []
    for (const [locale, copy] of [
      ["nl-NL", nl],
      ["de-DE", de],
    ] as const)
      for (const [key, text] of Object.entries(copy))
        for (const bad of Object.keys(forbidden[locale]))
          if (new RegExp(`\\b${bad}`).test(text))
            hits.push(
              `${locale} ${key}: ${bad} (use ${forbidden[locale][bad]})`
            )
    expect(hits).toEqual([])
  })

  it("de support draft templates use du", () => {
    const src = readFileSync(
      join(__dirname, "../../../lib/support/draft.ts"),
      "utf8"
    )
    const de = src.slice(
      src.indexOf("  de: {\n    greeting"),
      src.indexOf("/** Shapes accepted")
    )
    expect(de.length).toBeGreaterThan(500)
    expect(DE_FORMAL.test(de)).toBe(false)
  })
})
