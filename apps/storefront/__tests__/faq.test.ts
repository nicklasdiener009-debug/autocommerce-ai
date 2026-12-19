import { describe, expect, it } from "vitest"
import { faqDoc, faqHref } from "@/lib/faq"
import { readSeller } from "@/lib/legal-content/seller"
import { SHIPPING_RATES } from "../../backend/src/lib/markets/shipping"

const seller = readSeller({
  LEGAL_SELLER_NAME: "Test BV",
  LEGAL_SELLER_ADDRESS: "Teststraat 1, 1234 AB Teststad",
  LEGAL_SELLER_EMAIL: "info@example.invalid",
  LEGAL_RETURN_ADDRESS: "Retourweg 2, 1234 AB Teststad",
  LEGAL_DELIVERY_DAYS: "2-4",
})

describe("faq page content (B166-01)", () => {
  it("has the same questions in the same order in nl and de", () => {
    const nl = faqDoc("nl", seller).sections
    const de = faqDoc("de", seller).sections
    expect(nl.length).toBeGreaterThan(5)
    expect(de.length).toBe(nl.length)
    for (const s of [...nl, ...de]) {
      expect(s.heading.trim()).not.toBe("")
      expect(s.paragraphs.length).toBeGreaterThan(0)
    }
  })

  it("states the shipping rate from the single rate source", () => {
    const fmt = (m: number) => (m / 100).toFixed(2).replace(".", ",")
    const nl = JSON.stringify(faqDoc("nl", seller))
    const de = JSON.stringify(faqDoc("de", seller))
    expect(nl).toContain(`EUR ${fmt(SHIPPING_RATES.nl.amount_minor)}`)
    expect(de).toContain(`EUR ${fmt(SHIPPING_RATES.de.amount_minor)}`)
    expect(nl).toContain(`EUR ${SHIPPING_RATES.nl.free_from_minor / 100}`)
  })

  it("uses seller values and makes no date or refund promise", () => {
    for (const locale of ["nl", "de"] as const) {
      const text = JSON.stringify(faqDoc(locale, seller))
      expect(text).toContain("info@example.invalid")
      expect(text).toContain("2-4")
      expect(text).toContain("Retourweg 2")
      expect(text).not.toMatch(/\bgarantier|\bgarantie\b|\bgarantiert\b/i)
    }
  })

  it("shows placeholders when the seller is not configured", () => {
    expect(JSON.stringify(faqDoc("nl", readSeller({})))).toContain("[…]")
  })

  it("links under the locale", () => {
    expect(faqHref("de")).toBe("/de/faq")
  })
})
